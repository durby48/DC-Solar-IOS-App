-- A converted lead's history follows it onto the customer (2026-12-13, app
-- review B1 / A7).
--
-- Before: converting a lead (CRM "Convert", the estimate button, or booking a
-- service visit) made a customer, but the lead's texts and calls kept only
-- `messages.lead_id`. The customer thread started empty, and the old texts sat
-- in a separate number-only thread in the inbox; a booked lead's workspace
-- opened the customer's thread and never showed them.
--
-- Now:
--   1. `leads.converted_customer_id` — the customer a lead became. Set by the
--      app's convertLeadToCustomer, and derived automatically from
--      `converted_job_id` (the job's customer) for booking RPCs and anything
--      else that links a job.
--   2. ONE server-side place moves the history: trigger `leads_link_customer`
--      (BEFORE UPDATE of converted_job_id / converted_customer_id) calls
--      `attach_lead_history`, which stamps the customer id on the lead's
--      messages (texts + calls), note entries (`customer_notes.lead_id`) and
--      tasks wherever customer_id is still empty. Lead-only tables
--      (appointments, projections, status history) have no customer column
--      and are left alone.
--      Unlinking (cancel_service_visit clears converted_job_id, then deletes
--      the customer if nothing else hangs off it) DETACHES exactly what was
--      attached, so the cancel still cleans up its customer and tasks are
--      never cascade-deleted with it.
--   3. A text logged later against the lead only (lead_id set, no customer,
--      no contact) is filed under the lead's customer too (`messages`
--      BEFORE INSERT trigger).
--   4. Non-admins cannot point a lead at an arbitrary customer (same rule as
--      leads_guard_ownership for converted_job_id).
--   5. BACKFILL: leads already linked through a job, and won leads converted
--      without a job (matched to the customer made from them: same phone or
--      email, created at/after the lead), get converted_customer_id and their
--      history attached.
--
-- Read/unread state is NOT touched: only customer_id / converted_customer_id
-- change. Silent (no pushes). Idempotent: safe to re-run.

begin;

set local app.silent_notify = 'on';

alter table public.leads
  add column if not exists converted_customer_id uuid references public.customers(id) on delete set null;

create index if not exists leads_converted_customer_idx
  on public.leads (converted_customer_id) where converted_customer_id is not null;

comment on column public.leads.converted_customer_id is
  'The customer this lead became (convert, estimate or booked visit). Set by '
  'the app or derived from converted_job_id by trigger leads_link_customer, '
  'which also moves the lead''s messages / note entries / tasks onto it.';

-- ---------------------------------------------------------------------------
-- tasks_guard_update (2026-09-11_task_ownership.sql) refuses any customer_id
-- change unless the JWT is an admin's. That blocked the backfill below (no JWT)
-- and would have failed a rep's service-visit booking on a lead with a task.
-- Same body, plus one narrow exception: attach/detach_lead_history set
-- app.task_customer_bypass around their own tasks update, and only the
-- customer_id check honours it. (Found applying this migration, 2026-12-13.)
-- ---------------------------------------------------------------------------
create or replace function public.tasks_guard_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_by := public.jwt_email();
  if not public.is_company_admin(new.company) then
    if new.created_by  is distinct from old.created_by
       or new.company  is distinct from old.company
       or (new.customer_id is distinct from old.customer_id
           and coalesce(current_setting('app.task_customer_bypass', true), '') <> 'on')
       or new.lead_id  is distinct from old.lead_id
       or new.job_id   is distinct from old.job_id then
      raise exception 'only an admin may change who a task belongs to'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.tasks_guard_update() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- attach / detach
-- ---------------------------------------------------------------------------
create or replace function public.attach_lead_history(p_lead_id uuid, p_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company text;
begin
  if p_lead_id is null or p_customer_id is null then
    return;
  end if;
  select company into v_company from public.customers where id = p_customer_id;
  if v_company is null then
    return;
  end if;

  update public.messages
     set customer_id = p_customer_id
   where lead_id = p_lead_id
     and company = v_company
     and customer_id is null
     and contact_id is null;

  update public.customer_notes
     set customer_id = p_customer_id
   where lead_id = p_lead_id
     and company = v_company
     and customer_id is null;

  perform set_config('app.task_customer_bypass', 'on', true);
  update public.tasks
     set customer_id = p_customer_id
   where lead_id = p_lead_id
     and company = v_company
     and customer_id is null;
  perform set_config('app.task_customer_bypass', 'off', true);
end;
$$;

create or replace function public.detach_lead_history(p_lead_id uuid, p_customer_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_lead_id is null or p_customer_id is null then
    return;
  end if;
  update public.messages      set customer_id = null where lead_id = p_lead_id and customer_id = p_customer_id;
  update public.customer_notes set customer_id = null where lead_id = p_lead_id and customer_id = p_customer_id;
  perform set_config('app.task_customer_bypass', 'on', true);
  update public.tasks         set customer_id = null where lead_id = p_lead_id and customer_id = p_customer_id;
  perform set_config('app.task_customer_bypass', 'off', true);
end;
$$;

revoke all on function public.attach_lead_history(uuid, uuid) from public, anon, authenticated;
revoke all on function public.detach_lead_history(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- leads: derive the customer, guard it, move the history
-- ---------------------------------------------------------------------------
create or replace function public.leads_link_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job_customer uuid;
  v_old_job_customer uuid;
  v_trusted boolean;
begin
  if new.converted_job_id is not null then
    select customer_id into v_job_customer from public.jobs where id = new.converted_job_id;
  end if;

  v_trusted := public.jwt_email() is null
            or public.is_company_admin(new.company)
            or coalesce(current_setting('app.lead_guard_bypass', true), '') = 'on';

  if tg_op = 'UPDATE' then
    -- The job link was cleared (a cancelled visit): forget the customer it
    -- implied, so its history detaches below.
    if old.converted_job_id is not null
       and new.converted_job_id is distinct from old.converted_job_id
       and new.converted_customer_id is not distinct from old.converted_customer_id
       and old.converted_customer_id is not null then
      select customer_id into v_old_job_customer from public.jobs where id = old.converted_job_id;
      if v_old_job_customer is not distinct from old.converted_customer_id then
        new.converted_customer_id := null;
      end if;
    end if;

    if new.converted_customer_id is not null
       and new.converted_customer_id is distinct from old.converted_customer_id
       and new.converted_customer_id is distinct from v_job_customer
       and not v_trusted then
      raise exception 'only an admin may link a lead to a customer' using errcode = '42501';
    end if;
  elsif new.converted_customer_id is not null
        and new.converted_customer_id is distinct from v_job_customer
        and not v_trusted then
    raise exception 'only an admin may link a lead to a customer' using errcode = '42501';
  end if;

  if new.converted_customer_id is null and v_job_customer is not null then
    new.converted_customer_id := v_job_customer;
  end if;

  if tg_op = 'UPDATE' then
    if old.converted_customer_id is not null
       and old.converted_customer_id is distinct from new.converted_customer_id then
      perform public.detach_lead_history(new.id, old.converted_customer_id);
    end if;
    if new.converted_customer_id is not null
       and new.converted_customer_id is distinct from old.converted_customer_id then
      perform public.attach_lead_history(new.id, new.converted_customer_id);
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.leads_link_customer() from public, anon, authenticated;

drop trigger if exists leads_link_customer on public.leads;
create trigger leads_link_customer
  before insert or update of converted_job_id, converted_customer_id on public.leads
  for each row execute function public.leads_link_customer();

-- ---------------------------------------------------------------------------
-- messages: a lead-only row for a converted lead files under its customer
-- ---------------------------------------------------------------------------
create or replace function public.messages_lead_to_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.lead_id is not null and new.customer_id is null and new.contact_id is null then
    select l.converted_customer_id into new.customer_id
      from public.leads l
     where l.id = new.lead_id and l.company = new.company;
  end if;
  return new;
end;
$$;

revoke all on function public.messages_lead_to_customer() from public, anon, authenticated;

drop trigger if exists messages_lead_to_customer on public.messages;
create trigger messages_lead_to_customer
  before insert on public.messages
  for each row execute function public.messages_lead_to_customer();

-- ---------------------------------------------------------------------------
-- Backfill (the trigger above attaches the history for each row it links)
-- ---------------------------------------------------------------------------
-- 1. Linked through a job (booked visits, converts that opened a project).
update public.leads l
   set converted_customer_id = j.customer_id
  from public.jobs j
 where j.id = l.converted_job_id
   and j.customer_id is not null
   and l.converted_customer_id is null;

-- 2. Won without a job: the customer convertLeadToCustomer made from it.
update public.leads l
   set converted_customer_id = (
         select c.id
           from public.customers c
          where c.company = l.company
            and c.archived_at is null
            and c.created_at >= l.created_at
            and (
              (l.phone_e164 is not null and c.phone_e164 = l.phone_e164)
              or (nullif(trim(l.email), '') is not null and lower(trim(c.email)) = lower(trim(l.email)))
            )
          order by c.created_at
          limit 1)
 where l.status = 'won'
   and l.converted_job_id is null
   and l.converted_customer_id is null
   and exists (
         select 1
           from public.customers c
          where c.company = l.company
            and c.archived_at is null
            and c.created_at >= l.created_at
            and (
              (l.phone_e164 is not null and c.phone_e164 = l.phone_e164)
              or (nullif(trim(l.email), '') is not null and lower(trim(c.email)) = lower(trim(l.email)))
            ));

-- 3. Re-run safety: anything still lead-only on an already-linked lead.
do $$
declare
  r record;
begin
  for r in select id, converted_customer_id from public.leads where converted_customer_id is not null loop
    perform public.attach_lead_history(r.id, r.converted_customer_id);
  end loop;
end;
$$;

commit;
