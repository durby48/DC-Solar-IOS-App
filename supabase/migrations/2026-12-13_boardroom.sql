-- The Boardroom (2026-12-13) — replaces the "Jarvis" hand-off as the owner's
-- in-app AI room. Six REPORT-ONLY agents brief Devon by voice every weekday
-- at 6:45 AM Central. Their "homework" runs earlier (~5:45 AM) in a scheduled
-- Claude session that reads the business through the DC Solar MCP connector
-- and WRITES each agent's briefing here through new MCP tools
-- (post_board_briefing / save_board_memory — supabase/functions/mcp).
-- The app (app/src/app/boardroom.tsx) reads the briefings, speaks them, and
-- records what Devon says back (memory / task / follow-up question).
--
-- Nothing here sends, changes or pays anything: agents only report.
--
-- Tables
--   board_agents        the six seats (name, role, colour token, voice)
--   board_briefings     one briefing per agent per meeting date (cards jsonb)
--   board_memory        what the board remembers ('board' = everyone)
--   board_meeting_log   Devon's replies and what became of them
--   board_settings      the monthly spending cap on live follow-up questions
--   assistant_usage     tokens + estimated cost per Anthropic call (written by
--                       the `assistant` edge function with the service role)
--
-- RLS: owner / operator (and an elevated developer) only, via
-- public.is_company_admin(company). Usage is read-only for them; only the
-- service role writes it. Idempotent; re-runnable.
begin;

-- ---------------------------------------------------------------- agents
create table if not exists public.board_agents (
  company       text not null default 'dc-solar',
  key           text not null check (key ~ '^[a-z][a-z0-9_]{1,31}$' and key <> 'board'),
  display_name  text not null,
  role          text not null default '',
  -- What this agent covers, for the homework session and the seat card.
  brief         text not null default '',
  sort_order    int  not null default 100,
  -- A colour TOKEN from app/src/constants/theme.ts accentCycle names
  -- (ocean, teal, indigo, violet, coral, amber, lime, rose); the app maps it.
  color         text not null default 'ocean',
  voice_rate    numeric not null default 1 check (voice_rate between 0.5 and 2),
  voice_pitch   numeric not null default 1 check (voice_pitch between 0.5 and 2),
  -- A voice NAME (e.g. "Samantha", "Google UK English Male"); null = automatic.
  voice_name    text,
  enabled       boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (company, key)
);

insert into public.board_agents (company, key, display_name, role, brief, sort_order, color, voice_pitch) values
  ('dc-solar', 'marketing', 'Marketing', 'Marketing director',
   'Impressions, website views, new leads and where they came from, ad spend and cost per lead; what to post or boost next.', 10, 'rose', 1.05),
  ('dc-solar', 'cfo', 'Fractional CFO', 'Finance',
   'Overdue invoices by age, pending payments, invoices that still need to be sent, cash position and anything unusual in the books.', 20, 'amber', 0.9),
  ('dc-solar', 'quality', 'Quality Control', 'Operations quality',
   'Active and completed jobs missing photos, logged hours or a contract; missing before/after photos; receipts without a job.', 30, 'teal', 1.0),
  ('dc-solar', 'growth', 'Growth', 'Growth strategist',
   'What to do this week to grow; yesterday''s events that still need logging; prep for tomorrow''s schedule and appointments.', 40, 'indigo', 0.95),
  ('dc-solar', 'invoices', 'Invoices & Reviews', 'Billing and reputation',
   'Drafts invoice emails with a Google review request for finished jobs. Devon approves every send; nothing goes out on its own.', 50, 'violet', 1.1),
  ('dc-solar', 'portfolio', 'Portfolio', 'Website portfolio curator',
   'Scores completed jobs for marketability (photos, story, system size, location) and asks whether to add them to the dcsolarkc.com portfolio.', 60, 'lime', 1.0)
on conflict (company, key) do nothing;

-- ---------------------------------------------------------------- briefings
create table if not exists public.board_briefings (
  id            uuid primary key default gen_random_uuid(),
  company       text not null default 'dc-solar',
  agent_key     text not null,
  meeting_date  date not null default ((now() at time zone 'America/Chicago')::date),
  headline      text not null default '',
  -- What the agent SAYS (150–300 words, plain sentences, no markdown).
  spoken_script text not null default '',
  -- [{ title, value?, detail?, severity: info|good|warn|urgent,
  --    link?: { kind: job|customer|lead|route, id?, route? } }]
  cards         jsonb not null default '[]'::jsonb check (jsonb_typeof(cards) = 'array'),
  -- Who wrote it: 'homework' (the scheduled session), 'claude' (a chat), 'manual'.
  source        text not null default 'homework',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (company, agent_key) references public.board_agents (company, key) on delete cascade,
  unique (company, agent_key, meeting_date)
);
create index if not exists board_briefings_date_idx on public.board_briefings (company, meeting_date desc);

-- ---------------------------------------------------------------- memory
create table if not exists public.board_memory (
  id          uuid primary key default gen_random_uuid(),
  company     text not null default 'dc-solar',
  -- An agent key, or 'board' for something every agent should know.
  agent_key   text not null default 'board',
  body        text not null check (length(btrim(body)) between 1 and 2000),
  kind        text not null default 'preference' check (kind in ('preference', 'instruction', 'watch')),
  -- meeting = said in the Boardroom; manual = typed/edited in the app or the
  -- floating mic; claude = saved from a Claude chat through the connector.
  source      text not null default 'manual' check (source in ('meeting', 'manual', 'claude')),
  active      boolean not null default true,
  created_by  text default lower(public.jwt_email()),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists board_memory_agent_idx on public.board_memory (company, agent_key, active, created_at desc);

-- agent_key is 'board' or a real seat (no FK: 'board' is not a seat).
create or replace function public.board_memory_check_agent()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.agent_key := lower(btrim(new.agent_key));
  if new.agent_key <> 'board' and not exists (
    select 1 from board_agents a where a.company = new.company and a.key = new.agent_key
  ) then
    raise exception 'Unknown board agent: %', new.agent_key using errcode = '23503';
  end if;
  new.updated_at := now();
  if new.created_by is not null then new.created_by := lower(new.created_by); end if;
  return new;
end $$;
drop trigger if exists board_memory_check_agent on public.board_memory;
create trigger board_memory_check_agent before insert or update on public.board_memory
  for each row execute function public.board_memory_check_agent();

-- ---------------------------------------------------------------- meeting log
create table if not exists public.board_meeting_log (
  id               uuid primary key default gen_random_uuid(),
  company          text not null default 'dc-solar',
  meeting_date     date not null default ((now() at time zone 'America/Chicago')::date),
  agent_key        text not null default 'board',
  reply_transcript text not null default '',
  outcome          text not null check (outcome in ('memory', 'task', 'question')),
  memory_id        uuid references public.board_memory (id) on delete set null,
  task_title       text,
  question         text,
  answer           text,
  created_by       text default lower(public.jwt_email()),
  created_at       timestamptz not null default now()
);
create index if not exists board_meeting_log_date_idx on public.board_meeting_log (company, meeting_date desc, created_at);

-- ---------------------------------------------------------------- settings
create table if not exists public.board_settings (
  company                  text primary key default 'dc-solar',
  -- Hard monthly cap (USD, estimated from tokens) on live follow-up questions.
  monthly_question_cap_usd numeric not null default 50 check (monthly_question_cap_usd >= 0),
  updated_by               text,
  updated_at               timestamptz not null default now()
);
insert into public.board_settings (company) values ('dc-solar') on conflict (company) do nothing;

-- ---------------------------------------------------------------- usage
create table if not exists public.assistant_usage (
  id             bigint generated always as identity primary key,
  company        text not null default 'dc-solar',
  email          text,
  -- 'boardroom' (live follow-up questions) or 'chat' (the old Jarvis chat).
  mode           text not null default 'boardroom',
  model          text,
  input_tokens   int not null default 0,
  output_tokens  int not null default 0,
  cost_usd       numeric(10, 4) not null default 0,
  created_at     timestamptz not null default now()
);
create index if not exists assistant_usage_month_idx on public.assistant_usage (company, created_at desc);

-- ---------------------------------------------------------------- RLS
alter table public.board_agents      enable row level security;
alter table public.board_briefings   enable row level security;
alter table public.board_memory      enable row level security;
alter table public.board_meeting_log enable row level security;
alter table public.board_settings    enable row level security;
alter table public.assistant_usage   enable row level security;

revoke all on public.board_agents, public.board_briefings, public.board_memory,
  public.board_meeting_log, public.board_settings, public.assistant_usage from anon, authenticated;
grant select, update on public.board_agents to authenticated;
grant select, delete on public.board_briefings to authenticated;
grant select, insert, update, delete on public.board_memory to authenticated;
grant select, insert, delete on public.board_meeting_log to authenticated;
grant select, update on public.board_settings to authenticated;
grant select on public.assistant_usage to authenticated;

drop policy if exists board_agents_admin on public.board_agents;
create policy board_agents_admin on public.board_agents for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

drop policy if exists board_briefings_admin on public.board_briefings;
create policy board_briefings_admin on public.board_briefings for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

drop policy if exists board_memory_admin on public.board_memory;
create policy board_memory_admin on public.board_memory for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

drop policy if exists board_meeting_log_admin on public.board_meeting_log;
create policy board_meeting_log_admin on public.board_meeting_log for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

drop policy if exists board_settings_admin on public.board_settings;
create policy board_settings_admin on public.board_settings for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

drop policy if exists assistant_usage_admin_read on public.assistant_usage;
create policy assistant_usage_admin_read on public.assistant_usage for select to authenticated
  using (public.is_company_admin(company));

commit;

-- RLS proof to run after applying (CLAUDE.md: simulate the user):
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<an owner/operator>","role":"authenticated"}';
--   select count(*) from public.board_agents;        -- expect 6
--   rollback;
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<a crew login>","role":"authenticated"}';
--   select count(*) from public.board_agents;        -- expect 0
--   select count(*) from public.assistant_usage;     -- expect 0
--   insert into public.board_memory (body) values ('x');  -- expect an RLS error
--   rollback;
