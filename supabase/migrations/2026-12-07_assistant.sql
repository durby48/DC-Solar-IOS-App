-- The in-app voice assistant ("Jarvis", build 43, 2026-12-07).
--
-- Conversations with the `assistant` edge function. The function writes every
-- row with the service role; the app only READS its own threads/messages,
-- deletes its own threads, and marks its own proposed actions done/dismissed
-- after Devon confirms one on a card (the app runs the confirmed action itself
-- through the normal lib functions, under his own RLS).
--
-- OWNER-ONLY: every row carries owner_email, and every policy is
-- `owner_email = lower(jwt_email())` AND the person is still a company admin.
-- Nobody else — not another admin — sees someone's assistant history.
begin;

create table if not exists public.assistant_threads (
  id uuid primary key default gen_random_uuid(),
  company text not null default 'dc-solar',
  owner_email text not null,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistant_threads_owner_idx on public.assistant_threads (owner_email, updated_at desc);

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.assistant_threads (id) on delete cascade,
  company text not null default 'dc-solar',
  owner_email text not null,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  -- Drafts (blog / newsletter / social / website copy) and tool notes the app shows as cards.
  extras jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists assistant_messages_thread_idx on public.assistant_messages (thread_id, created_at);

create table if not exists public.assistant_actions (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.assistant_threads (id) on delete cascade,
  message_id uuid references public.assistant_messages (id) on delete cascade,
  company text not null default 'dc-solar',
  owner_email text not null,
  kind text not null check (kind in ('send_text', 'create_task', 'add_note', 'add_appointment', 'schedule_job_day', 'create_estimate_draft')),
  params jsonb not null default '{}'::jsonb,
  summary text not null default '',
  status text not null default 'proposed' check (status in ('proposed', 'done', 'dismissed', 'failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists assistant_actions_thread_idx on public.assistant_actions (thread_id, created_at);

alter table public.assistant_threads enable row level security;
alter table public.assistant_messages enable row level security;
alter table public.assistant_actions enable row level security;

revoke all on public.assistant_threads, public.assistant_messages, public.assistant_actions from anon, authenticated;
grant select, delete on public.assistant_threads to authenticated;
grant update (title) on public.assistant_threads to authenticated;
grant select on public.assistant_messages to authenticated;
grant select on public.assistant_actions to authenticated;
grant update (status, result, decided_at) on public.assistant_actions to authenticated;

drop policy if exists assistant_threads_own on public.assistant_threads;
create policy assistant_threads_own on public.assistant_threads
  for all to authenticated
  using (owner_email = lower(public.jwt_email()) and public.is_company_admin(company))
  with check (owner_email = lower(public.jwt_email()) and public.is_company_admin(company));

drop policy if exists assistant_messages_own on public.assistant_messages;
create policy assistant_messages_own on public.assistant_messages
  for select to authenticated
  using (owner_email = lower(public.jwt_email()) and public.is_company_admin(company));

drop policy if exists assistant_actions_own on public.assistant_actions;
create policy assistant_actions_own on public.assistant_actions
  for all to authenticated
  using (owner_email = lower(public.jwt_email()) and public.is_company_admin(company))
  with check (owner_email = lower(public.jwt_email()) and public.is_company_admin(company));

commit;
