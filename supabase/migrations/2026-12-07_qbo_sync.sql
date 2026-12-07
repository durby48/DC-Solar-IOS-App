-- Automatic app → QuickBooks sync for jobs, estimates and invoices (2026-12-07).
--
-- WHY: Devon — "Build the automatic sync". Until now jobs, estimates and invoices
-- reached QuickBooks only when someone ran scripts/qbo/import.mjs or a one-off
-- fix script. The `qbo-sync` edge function now does it on every change.
--
-- WHAT THE SYNC DOES (supabase/functions/qbo-sync/index.ts):
--   job       → QuickBooks customer + sub-customer "DC-26xxx <job name>" (the
--               same shape import.mjs and qbo-books ensureProject() make)
--   estimate  → QuickBooks Estimate (non-posting)
--   invoice   → QuickBooks Invoice, only once the job is billed (a payment, or
--               stage Pending Payment / Complete — import.mjs's rule)
--   It NEVER creates Purchases, Deposits or Payments (the Chase feed does) and
--   NEVER tags an expense to a job (Devon confirms every one himself).
--
-- HOW IT IS CALLED (no secret anywhere in SQL):
--   jobs / finance_entries trigger → qbo_sync_enqueue(payload)
--     → INSERT qbo_sync_queue (payload) → pg_net POST qbo-sync {queueId}
--     → qbo-sync takes that row (once) and runs its payload.
--   cron: hourly sweep + nightly full sweep, the same way.
-- NOTHING HERE CAN FAIL A WRITE: qbo_sync_enqueue swallows every error, and
-- pg_net is asynchronous anyway. A lost call is picked up by the hourly sweep.
--
-- WHERE TO SEE WHY SOMETHING DIDN'T SYNC: public.qbo_sync_log (admins read), or
-- Systems Management → QuickBooks → Automatic sync in the app.
--
-- Idempotent: safe to re-run.

begin;

-- 1. The log -----------------------------------------------------------------
create table if not exists public.qbo_sync_log (
  id         bigint generated always as identity primary key,
  company    text not null default 'dc-solar',
  kind       text not null,            -- job | estimate | invoice | sweep
  app_id     uuid,                     -- jobs.id or finance_entries.id
  job_id     uuid,                     -- the job it belongs to (for the per-job status)
  ok         boolean not null,
  action     text,                     -- created | updated | linked | renamed | deleted | skipped | error
  qbo_id     text,
  message    text,
  created_at timestamptz not null default now()
);
create index if not exists qbo_sync_log_job_idx on public.qbo_sync_log (job_id, created_at desc);
create index if not exists qbo_sync_log_app_idx on public.qbo_sync_log (kind, app_id, created_at desc);
create index if not exists qbo_sync_log_recent_idx on public.qbo_sync_log (created_at desc);

comment on table public.qbo_sync_log is
  'Every write the qbo-sync edge function made to QuickBooks and every reason it could not. '
  'Written by the service role only; admins read.';

alter table public.qbo_sync_log enable row level security;
revoke all on public.qbo_sync_log from anon, authenticated;
grant select on public.qbo_sync_log to authenticated;
drop policy if exists qbo_sync_log_admin_read on public.qbo_sync_log;
create policy qbo_sync_log_admin_read on public.qbo_sync_log
  for select to authenticated using (public.is_company_admin(company));

-- 2. Claims: one worker per object at a time (a trigger and the sweep can race)
create table if not exists public.qbo_sync_claims (
  key        text primary key,
  claimed_at timestamptz not null default now()
);
alter table public.qbo_sync_claims enable row level security;
revoke all on public.qbo_sync_claims from anon, authenticated;

create or replace function public.qbo_sync_claim(p_key text, p_ttl_seconds int default 300)
returns boolean
language sql
security definer
set search_path = public
as $$
  with c as (
    insert into public.qbo_sync_claims (key) values (p_key)
    on conflict (key) do update set claimed_at = now()
      where public.qbo_sync_claims.claimed_at < now() - make_interval(secs => p_ttl_seconds)
    returning true as got
  )
  select coalesce((select got from c), false);
$$;
create or replace function public.qbo_sync_release(p_key text)
returns void
language sql
security definer
set search_path = public
as $$ delete from public.qbo_sync_claims where key = p_key $$;
revoke all on function public.qbo_sync_claim(text, int) from public, anon, authenticated;
revoke all on function public.qbo_sync_release(text) from public, anon, authenticated;
grant execute on function public.qbo_sync_claim(text, int) to service_role;
grant execute on function public.qbo_sync_release(text) to service_role;

-- 3. qbo_links.app_fp — what the sync last sent (or adopted), hashed from the APP
-- side. Separate from `fingerprint`, which scripts/qbo/import.mjs owns. A link
-- with app_fp null was made before the sync: the sync records a baseline and
-- writes nothing, so it only ever pushes changes made in the app from now on.
alter table public.qbo_links add column if not exists app_fp text;

-- 4. The queue: the database is the queue, the HTTP call is only a nudge --------
-- (the dropbox_job_folders pattern). qbo_sync_enqueue() stores the request and
-- POSTs ONLY its row id to qbo-sync. qbo-sync takes the row (once, within an hour)
-- and runs the payload stored here, so the endpoint needs no shared secret: a
-- caller can only make it run requests the database itself queued. No secret is
-- copied anywhere. (A first draft relayed through notify_ticks + `notify`; that is
-- undone below — notify was not changed.)
alter table public.notify_ticks drop column if exists payload;
delete from public.notify_ticks where kind not in ('reminders', 'email_watch');
alter table public.notify_ticks drop constraint if exists notify_ticks_kind_check;
alter table public.notify_ticks add constraint notify_ticks_kind_check
  check (kind in ('reminders', 'email_watch'));

create table if not exists public.qbo_sync_queue (
  id         bigint generated always as identity primary key,
  payload    jsonb not null,
  created_at timestamptz not null default now(),
  taken_at   timestamptz
);
create index if not exists qbo_sync_queue_open_idx on public.qbo_sync_queue (created_at) where taken_at is null;
alter table public.qbo_sync_queue enable row level security;
revoke all on public.qbo_sync_queue from anon, authenticated;

create or replace function public.qbo_sync_enqueue(p_payload jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  if coalesce(current_setting('app.qbo_sync_off', true), '') = 'on' then
    return; -- bulk data fixes can opt out; the hourly sweep still catches up
  end if;
  insert into public.qbo_sync_queue (payload) values (p_payload) returning id into v_id;
  perform net.http_post(
    url     := 'https://kjamxfezsathrsbztiln.supabase.co/functions/v1/qbo-sync',
    headers := jsonb_build_object('content-type', 'application/json'),
    body    := jsonb_build_object('queueId', v_id),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'qbo_sync_enqueue: %', sqlerrm;
end;
$$;
revoke all on function public.qbo_sync_enqueue(jsonb) from public, anon, authenticated;

-- 5. Triggers -------------------------------------------------------------------
create or replace function public.qbo_sync_jobs_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.qbo_sync_enqueue(jsonb_build_object('action', 'job', 'jobId', new.id));
  return new;
exception when others then
  raise warning 'qbo_sync_jobs_trg: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists jobs_qbo_sync_ins on public.jobs;
create trigger jobs_qbo_sync_ins
  after insert on public.jobs
  for each row when (not coalesce(new.is_internal, false))
  execute function public.qbo_sync_jobs_trg();

drop trigger if exists jobs_qbo_sync_upd on public.jobs;
create trigger jobs_qbo_sync_upd
  after update of name, job_number, customer_id, stage, is_internal on public.jobs
  for each row when (
    not coalesce(new.is_internal, false) and (
      old.name is distinct from new.name
      or old.job_number is distinct from new.job_number
      or old.customer_id is distinct from new.customer_id
      or coalesce(old.is_internal, false) is distinct from coalesce(new.is_internal, false)
      or (new.stage in ('Pending Payment', 'Complete') and old.stage is distinct from new.stage)
    )
  )
  execute function public.qbo_sync_jobs_trg();

create or replace function public.qbo_sync_entries_trg()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.type = 'payment' then
    -- A first payment makes the job "billed": its invoice may now be due in QuickBooks.
    perform public.qbo_sync_enqueue(jsonb_build_object('action', 'invoice', 'jobId', new.job_id));
  else
    perform public.qbo_sync_enqueue(jsonb_build_object('action', new.type, 'entryId', new.id));
  end if;
  return new;
exception when others then
  raise warning 'qbo_sync_entries_trg: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists finance_entries_qbo_sync_ins on public.finance_entries;
create trigger finance_entries_qbo_sync_ins
  after insert on public.finance_entries
  for each row when (
    new.type in ('estimate', 'invoice')
    or (new.type = 'payment' and new.job_id is not null)
  )
  execute function public.qbo_sync_entries_trg();

drop trigger if exists finance_entries_qbo_sync_upd on public.finance_entries;
create trigger finance_entries_qbo_sync_upd
  after update of amount, line_items, status, job_id, occurred_on, document_number, document_meta on public.finance_entries
  for each row when (
    new.type in ('estimate', 'invoice') and (
      old.amount is distinct from new.amount
      or old.line_items is distinct from new.line_items
      or old.status is distinct from new.status
      or old.job_id is distinct from new.job_id
      or old.occurred_on is distinct from new.occurred_on
      or old.document_number is distinct from new.document_number
      or (old.document_meta ->> 'valid_until') is distinct from (new.document_meta ->> 'valid_until')
    )
  )
  execute function public.qbo_sync_entries_trg();

-- 6. Sweeps: hourly (missing links + app changes) and nightly (also retries
-- anything that keeps failing; prunes the log after 180 days) ---------------------
create or replace function public.prune_qbo_sync_log()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.qbo_sync_log where created_at < now() - interval '180 days';
  delete from public.qbo_sync_claims where claimed_at < now() - interval '1 day';
  delete from public.qbo_sync_queue where created_at < now() - interval '3 days';
$$;
revoke all on function public.prune_qbo_sync_log() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('qbo-sync-hourly', 'qbo-sync-nightly');
  perform cron.schedule('qbo-sync-hourly', '23 * * * *',
    $c$select public.qbo_sync_enqueue('{"action":"sweep"}'::jsonb)$c$);
  -- 08:41 UTC = 2:41 am Central (standard time)
  perform cron.schedule('qbo-sync-nightly', '41 8 * * *',
    $c$select public.prune_qbo_sync_log(); select public.qbo_sync_enqueue('{"action":"sweep","full":true}'::jsonb)$c$);
end $$;

commit;

-- VERIFY
--   select tgname, tgrelid::regclass from pg_trigger where tgname like '%qbo_sync%';
--   select jobname, schedule, active from cron.job where jobname like 'qbo-sync%';
--   select has_function_privilege('authenticated', 'public.qbo_sync_enqueue(jsonb)', 'execute'); -- false
--   select kind, ok, action, message, created_at from public.qbo_sync_log order by id desc limit 20;
--   select id, payload, created_at, taken_at from public.qbo_sync_queue order by id desc limit 5;
--   select id, status_code, content, created from net._http_response order by id desc limit 5;
