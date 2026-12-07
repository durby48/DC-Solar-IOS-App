-- Artwork pipeline: queue, worker, and a cause for every attempt (2026-12-07).
--
-- WHY. job_artwork had no row newer than 2026-09-12 while the company had 29
-- newer jobs. Two confirmed causes:
--   1. property-art answered the browser's CORS preflight (OPTIONS) with
--      405 "POST only" and sent no Access-Control-* headers, so EVERY
--      "Generate" press on the web app (app.dcsolarkc.com) died in the browser
--      before the function ran — no row, no log, only supabase-js's generic
--      "Failed to send a request to the Edge Function". (card-art and
--      card-forge had CORS; property-art never did.)
--   2. Nothing generated art automatically: a new job only got art when an
--      admin opened it and pressed the button, so new jobs stayed blank.
-- And when an attempt DID run, a killed worker left the row 'pending' forever
-- and a failed regenerate hid the previous good picture.
--
-- WHAT THIS ADDS
--   art_queue     — one row per piece of artwork to (re)draw: 'property'
--                   (job house cartoon) or 'card' (trading-card art). Claimed
--                   by the art-worker edge function with FOR UPDATE SKIP
--                   LOCKED, retried with backoff, failed for good on a safety
--                   block or a Street View ZERO_RESULTS with no photo.
--   art_attempts  — EVERY attempt, from every path (worker, the job screen,
--                   the card screen, marketing): stage, http_status,
--                   finish_reason, block_reason and a plain-English cause.
--                   "Why did this fail?" is one query:
--                     select created_at, kind, target, stage, cause
--                     from art_attempts where not ok order by id desc limit 20;
--   art_ticks     — the cron heartbeat. Same pattern as notify_ticks: its
--                   trigger is the EXISTING notify_webhook(), and `notify`
--                   forwards to art-worker with the NOTIFY_SECRET it already
--                   has. No new copy of any secret.
--   card_history  — a snapshot of a card before card-forge's refresh rewrites
--                   it, so any refresh can be undone by hand.
--   job_artwork   — working_since / last_cause / last_stage / last_attempt_at.
--                   status 'ready' now STAYS ready while a regenerate runs or
--                   after it fails; the new picture is written to a new path
--                   and swapped in only on success.
--
-- Cron: every minute, a tick is inserted ONLY when there is work (queued and
-- due, or a stale running row to sweep), so an idle queue costs nothing.
-- art_sweep() marks anything running/pending for > 10 min as
-- 'timed out (worker killed)'.
--
-- Idempotent: safe to re-run.

begin;

-- ---------------------------------------------------------------------------
-- job_artwork: in-progress tracked separately from the picture
-- ---------------------------------------------------------------------------
alter table public.job_artwork add column if not exists working_since timestamptz;
alter table public.job_artwork add column if not exists last_cause text;
alter table public.job_artwork add column if not exists last_stage text;
alter table public.job_artwork add column if not exists last_attempt_at timestamptz;

-- ---------------------------------------------------------------------------
-- art_queue
-- ---------------------------------------------------------------------------
create table if not exists public.art_queue (
  id bigint generated always as identity primary key,
  company text not null default 'dc-solar',
  kind text not null check (kind in ('property', 'card')),
  -- job uuid (property) or card id (card)
  target text not null,
  job_id uuid,
  force boolean not null default true,
  photo_path text,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  priority smallint not null default 5,
  attempts smallint not null default 0,
  max_attempts smallint not null default 3,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by text,
  finished_at timestamptz,
  last_stage text,
  last_cause text,
  permanent boolean not null default false,
  batch text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists art_queue_active_key
  on public.art_queue (kind, target) where status in ('queued', 'running');
create index if not exists art_queue_due_idx on public.art_queue (status, next_attempt_at);
create index if not exists art_queue_batch_idx on public.art_queue (batch, kind, status);

alter table public.art_queue enable row level security;
revoke all on public.art_queue from anon, authenticated;
grant select on public.art_queue to authenticated;
drop policy if exists art_queue_admin_read on public.art_queue;
create policy art_queue_admin_read on public.art_queue for select to authenticated
  using (public.is_company_admin(company));

-- ---------------------------------------------------------------------------
-- art_attempts — the cause log
-- ---------------------------------------------------------------------------
create table if not exists public.art_attempts (
  id bigint generated always as identity primary key,
  company text not null default 'dc-solar',
  created_at timestamptz not null default now(),
  kind text not null,            -- property | card | marketing
  target text not null,          -- job uuid | card id | marketing slot
  queue_id bigint,
  via text,                      -- worker | property-art | card-art | marketing-art
  stage text not null,           -- auth | input | street_view | photo | gemini | storage | db | timeout | budget | done
  ok boolean not null default false,
  http_status integer,
  finish_reason text,
  block_reason text,
  cause text not null,
  attempts integer,
  billed_calls integer not null default 0,
  duration_ms integer,
  model text,
  source text,                   -- streetview | photo | house | prompt
  caller text
);
create index if not exists art_attempts_target_idx on public.art_attempts (kind, target, id desc);
create index if not exists art_attempts_recent_idx on public.art_attempts (created_at desc);

alter table public.art_attempts enable row level security;
revoke all on public.art_attempts from anon, authenticated;
grant select on public.art_attempts to authenticated;
drop policy if exists art_attempts_admin_read on public.art_attempts;
create policy art_attempts_admin_read on public.art_attempts for select to authenticated
  using (public.is_company_admin(company));

-- ---------------------------------------------------------------------------
-- card_history — undo for card-forge refresh
-- ---------------------------------------------------------------------------
create table if not exists public.card_history (
  id bigint generated always as identity primary key,
  card_id text not null,
  version integer,
  snapshot jsonb not null,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists card_history_card_idx on public.card_history (card_id, id desc);
alter table public.card_history enable row level security;
revoke all on public.card_history from anon, authenticated;
grant select on public.card_history to authenticated;
drop policy if exists card_history_admin_read on public.card_history;
create policy card_history_admin_read on public.card_history for select to authenticated
  using (public.is_company_admin('dc-solar'));

-- ---------------------------------------------------------------------------
-- art_ticks — cron heartbeat through the existing notify_webhook()
-- ---------------------------------------------------------------------------
create table if not exists public.art_ticks (
  id bigint generated always as identity primary key,
  kind text not null default 'run',
  created_at timestamptz not null default now()
);
alter table public.art_ticks enable row level security;
revoke all on public.art_ticks from anon, authenticated;

drop trigger if exists art_ticks_trg on public.art_ticks;
create trigger art_ticks_trg
  after insert on public.art_ticks
  for each row
  execute function public.notify_webhook();

-- ---------------------------------------------------------------------------
-- Functions (service role only)
-- ---------------------------------------------------------------------------

-- Anything running/pending for more than 10 minutes was killed mid-flight.
create or replace function public.art_sweep()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := 0;
  r record;
begin
  for r in
    update public.art_queue q
       set status = case when q.attempts >= q.max_attempts then 'failed' else 'queued' end,
           finished_at = case when q.attempts >= q.max_attempts then now() else null end,
           next_attempt_at = now() + interval '1 minute',
           last_stage = 'timeout',
           last_cause = 'timed out (worker killed) — the run stopped after 10 minutes without reporting back',
           claimed_at = null,
           claimed_by = null,
           updated_at = now()
     where q.status = 'running' and q.claimed_at < now() - interval '10 minutes'
    returning q.id, q.kind, q.target, q.company
  loop
    insert into public.art_attempts (company, kind, target, queue_id, via, stage, ok, cause)
    values (r.company, r.kind, r.target, r.id, 'sweeper', 'timeout', false,
            'timed out (worker killed) — the run stopped after 10 minutes without reporting back');
    n := n + 1;
  end loop;

  -- property rows the OLD function left 'pending' forever, and new ones whose
  -- worker died: never hide an existing picture.
  update public.job_artwork a
     set status = case when a.art_path is not null then 'ready' else 'failed' end,
         error = case when a.art_path is null then 'timed out (worker killed)' else a.error end,
         last_cause = 'timed out (worker killed)',
         last_stage = 'timeout',
         working_since = null,
         updated_at = now()
   where (a.status = 'pending' and a.updated_at < now() - interval '10 minutes')
      or (a.working_since is not null and a.working_since < now() - interval '10 minutes');

  delete from public.art_ticks where created_at < now() - interval '1 day';
  return n;
end;
$$;
revoke all on function public.art_sweep() from public, anon, authenticated;

create or replace function public.art_claim(p_worker text, p_limit integer default 1)
returns setof public.art_queue
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.art_sweep();
  return query
  with c as (
    select q.id
      from public.art_queue q
     where q.status = 'queued'
       and q.next_attempt_at <= now()
       -- card art waits for that job's house art
       and not (q.kind = 'card' and q.job_id is not null and exists (
             select 1 from public.art_queue p
              where p.kind = 'property' and p.job_id = q.job_id and p.status in ('queued', 'running')))
     order by q.priority, q.id
     for update skip locked
     limit greatest(1, least(p_limit, 3))
  )
  update public.art_queue q
     set status = 'running', claimed_at = now(), claimed_by = p_worker,
         attempts = q.attempts + 1, updated_at = now()
    from c
   where q.id = c.id
  returning q.*;
end;
$$;
revoke all on function public.art_claim(text, integer) from public, anon, authenticated;

create or replace function public.art_enqueue(
  p_kind text, p_target text, p_job_id uuid default null, p_force boolean default true,
  p_photo_path text default null, p_batch text default null, p_by text default null,
  p_priority smallint default 5)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  select id into v_id from public.art_queue
   where kind = p_kind and target = p_target and status in ('queued', 'running');
  if v_id is not null then
    -- already waiting: a photo choice or a new batch label wins
    update public.art_queue
       set photo_path = coalesce(p_photo_path, photo_path),
           batch = coalesce(p_batch, batch),
           force = force or p_force,
           updated_at = now()
     where id = v_id and status = 'queued';
    return v_id;
  end if;
  insert into public.art_queue (kind, target, job_id, force, photo_path, batch, created_by, priority)
  values (p_kind, p_target, p_job_id, p_force, p_photo_path, p_batch, p_by, p_priority)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.art_enqueue(text, text, uuid, boolean, text, text, text, smallint) from public, anon, authenticated;

-- One tick per minute, only when there is something to do.
create or replace function public.art_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.art_queue where status = 'queued' and next_attempt_at <= now())
     or exists (select 1 from public.art_queue where status = 'running' and claimed_at < now() - interval '10 minutes')
     or exists (select 1 from public.job_artwork where working_since < now() - interval '10 minutes'
                 or (status = 'pending' and updated_at < now() - interval '10 minutes')) then
    if exists (select 1 from public.art_queue where status = 'queued' and next_attempt_at <= now()) then
      insert into public.art_ticks (kind) values ('run');
    else
      perform public.art_sweep();
    end if;
  end if;
end;
$$;
revoke all on function public.art_tick() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'art-worker';
  perform cron.schedule('art-worker', '* * * * *', $c$select public.art_tick()$c$);
end $$;

commit;
