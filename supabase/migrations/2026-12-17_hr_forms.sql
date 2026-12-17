-- HR forms (2026-12-17): surveys and reviews the office sends to the crew,
-- filled out in the app (Human Resources → Forms), results read by the people
-- on the viewer list only.
--
--   hr_forms            one row per form; `questions` is the form itself
--   hr_form_recipients  one row per person per form: who it was sent to,
--                       their answers and when they submitted (the
--                       completion status IS this table)
--   hr_form_viewers     who may read EVERYONE's answers. Deliberately NOT
--                       is_company_admin(): an operator who is not an owner
--                       must not read the crew's wage answers. Rows are
--                       seeded outside this repo (the repo is public).
--
-- Answers are written only through submit_hr_form() (security definer):
-- the caller must be a recipient of an open form, and only their own row
-- changes. There are no insert/update/delete policies for `authenticated`.
--
-- questions jsonb: [{ id, kind, label, help?, required?, low?, high? }]
--   kind: 'text' (one line) | 'long' (paragraph) | 'scale' (1-10) |
--         'money' (dollars per hour) | 'note' (text shown, nothing asked)
-- answers jsonb:   { <question id>: string | number }

begin;

create table if not exists public.hr_forms (
  id uuid primary key default gen_random_uuid(),
  company text not null default 'dc-solar',
  slug text not null unique,
  title text not null,
  subtitle text,
  intro text,
  questions jsonb not null default '[]'::jsonb,
  sort_order int not null default 0,
  is_open boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.hr_form_recipients (
  id uuid primary key default gen_random_uuid(),
  form_id uuid not null references public.hr_forms(id) on delete cascade,
  email text not null check (email = lower(email)),
  display_name text,
  answers jsonb,
  submitted_at timestamptz,
  assigned_at timestamptz not null default now(),
  unique (form_id, email)
);
create index if not exists hr_form_recipients_email_idx on public.hr_form_recipients (email);

create table if not exists public.hr_form_viewers (
  email text primary key check (email = lower(email))
);

alter table public.hr_forms enable row level security;
alter table public.hr_form_recipients enable row level security;
alter table public.hr_form_viewers enable row level security;

-- Is the signed-in person allowed to read every answer?
create or replace function public.hr_forms_can_view()
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select exists (
    select 1 from hr_form_viewers v
     where v.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

drop policy if exists hr_forms_read on public.hr_forms;
create policy hr_forms_read on public.hr_forms
  for select to authenticated
  using (
    public.hr_forms_can_view()
    or exists (
      select 1 from public.hr_form_recipients r
       where r.form_id = hr_forms.id
         and r.email = lower(coalesce(auth.jwt() ->> 'email', ''))
    )
  );

drop policy if exists hr_form_recipients_read on public.hr_form_recipients;
create policy hr_form_recipients_read on public.hr_form_recipients
  for select to authenticated
  using (
    email = lower(coalesce(auth.jwt() ->> 'email', ''))
    or public.hr_forms_can_view()
  );

-- hr_form_viewers: no policies at all (read only through hr_forms_can_view()).

-- Save (or update, while the form is open) the caller's own answers.
create or replace function public.submit_hr_form(p_form uuid, p_answers jsonb)
returns timestamptz
language plpgsql security definer
set search_path to 'public'
as $$
declare
  me text := lower(coalesce(auth.jwt() ->> 'email', ''));
  f public.hr_forms;
  clean jsonb := '{}'::jsonb;
  q jsonb;
  v jsonb;
  stamp timestamptz := now();
begin
  if me = '' then raise exception 'not signed in'; end if;
  select * into f from public.hr_forms where id = p_form;
  if not found then raise exception 'form not found'; end if;
  if not f.is_open then raise exception 'this form is closed'; end if;
  if not exists (select 1 from public.hr_form_recipients where form_id = p_form and email = me) then
    raise exception 'this form was not sent to you';
  end if;
  if jsonb_typeof(p_answers) is distinct from 'object' then raise exception 'answers must be an object'; end if;

  -- Keep only answers to questions the form actually asks, trimmed and capped.
  for q in select * from jsonb_array_elements(f.questions) loop
    continue when q ->> 'kind' = 'note';
    v := p_answers -> (q ->> 'id');
    if v is null or v = 'null'::jsonb then
      if coalesce((q ->> 'required')::boolean, false) then
        raise exception 'please answer: %', q ->> 'label';
      end if;
      continue;
    end if;
    if q ->> 'kind' = 'scale' then
      if jsonb_typeof(v) <> 'number' or (v::text)::numeric not between 1 and 10 then
        raise exception 'pick 1 to 10 for: %', q ->> 'label';
      end if;
      clean := clean || jsonb_build_object(q ->> 'id', round((v::text)::numeric));
    elsif q ->> 'kind' = 'money' then
      if jsonb_typeof(v) <> 'number' or (v::text)::numeric not between 0 and 1000 then
        raise exception 'enter a dollar amount for: %', q ->> 'label';
      end if;
      clean := clean || jsonb_build_object(q ->> 'id', round((v::text)::numeric, 2));
    else
      if jsonb_typeof(v) <> 'string' then raise exception 'bad answer for: %', q ->> 'label'; end if;
      if btrim(v #>> '{}') = '' then
        if coalesce((q ->> 'required')::boolean, false) then
          raise exception 'please answer: %', q ->> 'label';
        end if;
        continue;
      end if;
      clean := clean || jsonb_build_object(q ->> 'id', left(btrim(v #>> '{}'), 4000));
    end if;
  end loop;

  update public.hr_form_recipients
     set answers = clean, submitted_at = stamp
   where form_id = p_form and email = me;
  return stamp;
end;
$$;

revoke all on function public.submit_hr_form(uuid, jsonb) from public, anon;
grant execute on function public.submit_hr_form(uuid, jsonb) to authenticated;
revoke all on function public.hr_forms_can_view() from public, anon;
grant execute on function public.hr_forms_can_view() to authenticated;

commit;
