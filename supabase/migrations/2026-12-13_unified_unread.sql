-- One unread number, per person (2026-12-13, Devon: "It's difficult to clear
-- the alerts as they appear in multiple places in the app even if cleared in
-- one place").
--
-- BEFORE: two unrelated read states.
--   texts   messages.read_at        COMPANY-WIDE (Devon reading cleared Ken's)
--   alerts  notifications.read_at   PER PERSON
-- Reading a text thread stamped messages only, so its alert (and the app
-- icon badge) stayed lit; a tapped push never marked its alert; answered
-- calls counted as unread texts; a thread left open marked new texts read
-- unseen; and the texts badge counted every unread row ever while the inbox
-- only shows the newest 500.
--
-- AFTER:
-- 1. `message_reads` (message_id, email) — who has read which inbound text.
--    RLS: your own rows only (select / insert / delete). The app never
--    writes it directly; the functions below do, as you (SECURITY INVOKER),
--    so the `messages` RLS decides which texts you can mark at all.
-- 2. A text is UNREAD FOR ME when: inbound, channel 'sms' (calls never
--    count), less than 30 days old (older rows can never pile up out of
--    reach of the inbox), and no `message_reads` row of mine.
--    `messages.read_at` keeps its old meaning, "somebody on staff first read
--    it" (the MCP connector shows it); mark_thread_read stamps it when the
--    reader may update messages (admins).
-- 3. THE NUMBER (`my_unread()`): my unread alerts + my unread texts that do
--    NOT already have an unread alert of mine (a text alert carries dedupe
--    `sms_in:<MessageSid>`, and messages.twilio_sid is that sid) — so a text
--    with a push counts once. The app icon badge, the bells and every tab /
--    tile badge show this one figure. `unread_badge_for(email)` is the same
--    figure for notify's push badge (service role only).
-- 4. Reading a thread (`mark_thread_read`) marks its texts read for me AND my
--    text / call alerts about that thread. Marking an alert read or unread
--    (`set_alerts_read`) carries its text with it. `mark_all_read()` clears
--    both. `mark_call_alerts_read()` — opening Recents clears missed-call
--    alerts.
-- 5. Backfill: every current admin / sales person gets a read row for every
--    inbound text of the last 30 days that was already read company-wide,
--    so nobody wakes up to a month of "new" texts. Texts nobody had read
--    stay unread for everyone.
--
-- Idempotent: safe to re-run.

begin;

-- ---------------------------------------------------------------------------
-- 1. message_reads
-- ---------------------------------------------------------------------------

create table if not exists public.message_reads (
  message_id uuid not null references public.messages(id) on delete cascade,
  email text not null check (email = lower(email)),
  company text not null default 'dc-solar',
  read_at timestamptz not null default now(),
  primary key (message_id, email)
);

create index if not exists message_reads_email_idx on public.message_reads (email, read_at desc);

alter table public.message_reads enable row level security;

drop policy if exists mr_own_select on public.message_reads;
create policy mr_own_select on public.message_reads
  for select to authenticated
  using (email = lower(public.jwt_email()) and public.is_company_staff(company));

drop policy if exists mr_own_insert on public.message_reads;
create policy mr_own_insert on public.message_reads
  for insert to authenticated
  with check (email = lower(public.jwt_email()) and public.is_company_staff(company));

drop policy if exists mr_own_delete on public.message_reads;
create policy mr_own_delete on public.message_reads
  for delete to authenticated
  using (email = lower(public.jwt_email()));

revoke all on public.message_reads from anon;
revoke update, truncate on public.message_reads from authenticated;
grant select, insert, delete on public.message_reads to authenticated;

-- Other devices of the same person follow a read live.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_reads'
  ) then
    alter publication supabase_realtime add table public.message_reads;
  end if;
end $$;

-- Unread texts are found by (company, created_at) among inbound sms.
create index if not exists messages_inbound_sms_idx
  on public.messages (company, created_at desc)
  where direction = 'in' and channel = 'sms';

-- ---------------------------------------------------------------------------
-- 2. Backfill (current admins + sales; last 30 days; already read by someone)
-- ---------------------------------------------------------------------------

insert into public.message_reads (message_id, email, company, read_at)
select m.id, lower(e.email), m.company, coalesce(m.read_at, now())
  from public.messages m
  join public.employees e
    on e.company = m.company
   and e.role in ('owner', 'operator', 'sales', 'sales_manager')
 where m.direction = 'in'
   and m.channel = 'sms'
   and m.read_at is not null
   and m.created_at > now() - interval '30 days'
on conflict (message_id, email) do nothing;

-- ---------------------------------------------------------------------------
-- 3. The number
-- ---------------------------------------------------------------------------

-- My unread alerts, my unread texts (each flagged `covered` when an unread
-- alert of mine already counts it), and the one figure. SECURITY INVOKER:
-- `messages` RLS decides which texts are mine to see (admins all, a rep
-- their own records), `notifications` RLS gives only my own alerts.
create or replace function public.my_unread()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  me text := lower(public.jwt_email());
  v_alerts integer := 0;
  v_texts jsonb := '[]'::jsonb;
  v_uncovered integer := 0;
begin
  if me is null or me = '' then
    return jsonb_build_object('alerts', 0, 'texts', '[]'::jsonb, 'total', 0);
  end if;

  select count(*) into v_alerts
    from notifications n
   where n.recipient_email = me and n.read_at is null;

  with unread as (
    select m.id, m.customer_id, m.contact_id, m.lead_id, m.from_number, m.created_at,
           exists (
             select 1 from notifications n
              where n.recipient_email = me and n.read_at is null
                and m.twilio_sid is not null
                and n.dedupe_key = 'sms_in:' || m.twilio_sid
           ) as covered
      from messages m
     where m.company = 'dc-solar'
       and m.direction = 'in'
       and m.channel = 'sms'
       and m.created_at > now() - interval '30 days'
       and not exists (
         select 1 from message_reads r where r.message_id = m.id and r.email = me
       )
     order by m.created_at desc
     limit 500
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id,
           'customer_id', u.customer_id,
           'contact_id', u.contact_id,
           'lead_id', u.lead_id,
           'phone', u.from_number,
           'created_at', u.created_at,
           'covered', u.covered
         ) order by u.created_at desc), '[]'::jsonb),
         count(*) filter (where not u.covered)
    into v_texts, v_uncovered
    from unread u;

  return jsonb_build_object('alerts', v_alerts, 'texts', v_texts, 'total', v_alerts + v_uncovered);
end $$;
revoke all on function public.my_unread() from public, anon;
grant execute on function public.my_unread() to authenticated;

-- The same figure for one person, for the push badge (notify, service role).
-- SECURITY DEFINER sees every row, so it repeats the `messages` read rules
-- for that person: admins every text; a rep / sales manager the texts on
-- their own records (msg_sales_select, 2026-10-05_rep_numbers.sql).
create or replace function public.unread_badge_for(p_email text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  me text := lower(trim(coalesce(p_email, '')));
  v_emp_email text;
  v_role text;
  v_alerts integer := 0;
  v_texts integer := 0;
begin
  if me = '' then
    return 0;
  end if;

  select count(*) into v_alerts
    from notifications n
   where n.recipient_email = me and n.read_at is null;

  select e.email, e.role into v_emp_email, v_role
    from employees e
   where lower(e.email) = me and e.company = 'dc-solar'
   limit 1;

  if v_role in ('owner', 'operator', 'sales', 'sales_manager') then
    -- is_sales_rep_for_customer / is_sales_manager read the JWT: act as them,
    -- for this transaction only.
    if v_role in ('sales', 'sales_manager') then
      perform set_config(
        'request.jwt.claims',
        jsonb_build_object('email', v_emp_email, 'role', 'authenticated')::text,
        true
      );
    end if;
    select count(*) into v_texts
      from messages m
     where m.company = 'dc-solar'
       and m.direction = 'in'
       and m.channel = 'sms'
       and m.created_at > now() - interval '30 days'
       and not exists (select 1 from message_reads r where r.message_id = m.id and r.email = me)
       and not exists (
         select 1 from notifications n
          where n.recipient_email = me and n.read_at is null
            and m.twilio_sid is not null
            and n.dedupe_key = 'sms_in:' || m.twilio_sid
       )
       and (
         v_role in ('owner', 'operator')
         or (m.lead_id is not null and exists (
               select 1 from leads l
                where l.id = m.lead_id
                  and (v_role = 'sales_manager'
                       or (l.assigned_to is not null and lower(l.assigned_to) = me))))
         or (m.customer_id is not null and public.is_sales_rep_for_customer(m.customer_id))
       );
  end if;

  return v_alerts + v_texts;
end $$;
revoke all on function public.unread_badge_for(text) from public, anon, authenticated;
grant execute on function public.unread_badge_for(text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Marking
-- ---------------------------------------------------------------------------

-- Read ONE thread, as me: its inbound texts up to p_through (the newest
-- message the screen actually showed — a text that lands a second later
-- stays unread), and my text / call alerts about it. The thread shapes are
-- lib/comms.ts fetchThread()'s: a customer, a supplier contact, a lead, or a
-- stranger's number (rows filed on no customer and no contact).
create or replace function public.mark_thread_read(
  p_customer_id uuid default null,
  p_contact_id uuid default null,
  p_lead_id uuid default null,
  p_phone text default null,
  p_through timestamptz default null
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  me text := lower(public.jwt_email());
  v_through timestamptz := coalesce(p_through, now());
  v_ids uuid[];
  v_n integer := 0;
begin
  if me is null or me = '' then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_customer_id is null and p_contact_id is null and p_lead_id is null and coalesce(p_phone, '') = '' then
    return 0;
  end if;

  -- The thread's inbound texts I can see (messages RLS) and have not read.
  select coalesce(array_agg(m.id), '{}') into v_ids
    from messages m
   where m.company = 'dc-solar'
     and m.direction = 'in'
     and m.channel = 'sms'
     and m.created_at <= v_through
     and (
       (p_customer_id is not null and m.customer_id = p_customer_id)
       or (p_contact_id is not null and m.contact_id = p_contact_id)
       or (p_lead_id is not null and m.lead_id = p_lead_id)
       or (p_customer_id is null and p_contact_id is null and coalesce(p_phone, '') <> ''
           and m.customer_id is null and m.contact_id is null and m.from_number = p_phone)
     )
     and not exists (select 1 from message_reads r where r.message_id = m.id and r.email = me);

  if array_length(v_ids, 1) > 0 then
    insert into message_reads (message_id, email, company)
    select unnest(v_ids), me, 'dc-solar'
    on conflict (message_id, email) do nothing;
    get diagnostics v_n = row_count;

    -- The company-wide "first read" stamp, where I may write it (admins;
    -- for anyone else RLS matches no rows and this is a no-op).
    update messages
       set read_at = now(), read_by = me
     where id = any(v_ids) and read_at is null;
  end if;

  -- My alerts about this thread: a text alert once ITS text is read by me;
  -- any other text / call alert about the thread (missed call, text failed)
  -- now — the thread is on screen.
  update notifications n
     set read_at = now()
   where n.recipient_email = me
     and n.read_at is null
     and n.target ->> 'type' in ('sms_thread', 'call')
     and (
       (p_customer_id is not null and n.target ->> 'customerId' = p_customer_id::text)
       or (p_contact_id is not null and n.target ->> 'contactId' = p_contact_id::text)
       or (p_lead_id is not null and n.target ->> 'leadId' = p_lead_id::text)
       or (p_customer_id is null and p_contact_id is null and coalesce(p_phone, '') <> ''
           and n.target ->> 'phone' = p_phone
           and n.target ->> 'customerId' is null and n.target ->> 'contactId' is null)
     )
     and (
       coalesce(n.dedupe_key, '') not like 'sms\_in:%'
       or exists (
         select 1 from messages m
           join message_reads r on r.message_id = m.id and r.email = me
          where m.twilio_sid = substr(n.dedupe_key, 8)
       )
     );

  return v_n;
end $$;
revoke all on function public.mark_thread_read(uuid, uuid, uuid, text, timestamptz) from public, anon;
grant execute on function public.mark_thread_read(uuid, uuid, uuid, text, timestamptz) to authenticated;

-- Mark alerts read (p_read true) or unread (false). A text alert carries its
-- text with it, so the alert and the thread never disagree.
create or replace function public.set_alerts_read(p_ids uuid[], p_read boolean default true)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  me text := lower(public.jwt_email());
  v_sids text[];
  v_n integer := 0;
begin
  if me is null or me = '' then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if p_ids is null or array_length(p_ids, 1) is null then
    return 0;
  end if;

  update notifications
     set read_at = case when p_read then now() else null end
   where recipient_email = me
     and id = any(p_ids)
     and (case when p_read then read_at is null else read_at is not null end);
  get diagnostics v_n = row_count;

  select coalesce(array_agg(substr(dedupe_key, 8)), '{}') into v_sids
    from notifications
   where recipient_email = me and id = any(p_ids) and dedupe_key like 'sms\_in:%';

  if array_length(v_sids, 1) > 0 then
    if p_read then
      insert into message_reads (message_id, email, company)
      select m.id, me, m.company
        from messages m
       where m.twilio_sid = any(v_sids) and m.direction = 'in'
      on conflict (message_id, email) do nothing;
    else
      delete from message_reads r
       using messages m
       where r.message_id = m.id and r.email = me and m.twilio_sid = any(v_sids);
    end if;
  end if;

  return v_n;
end $$;
revoke all on function public.set_alerts_read(uuid[], boolean) from public, anon;
grant execute on function public.set_alerts_read(uuid[], boolean) to authenticated;

-- Everything of mine: every alert, every text that counts.
create or replace function public.mark_all_read()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  me text := lower(public.jwt_email());
  v_a integer := 0;
  v_t integer := 0;
begin
  if me is null or me = '' then
    raise exception 'not signed in' using errcode = '42501';
  end if;

  update notifications set read_at = now()
   where recipient_email = me and read_at is null;
  get diagnostics v_a = row_count;

  insert into message_reads (message_id, email, company)
  select m.id, me, m.company
    from messages m
   where m.company = 'dc-solar'
     and m.direction = 'in'
     and m.channel = 'sms'
     and m.created_at > now() - interval '30 days'
  on conflict (message_id, email) do nothing;
  get diagnostics v_t = row_count;

  return v_a + v_t;
end $$;
revoke all on function public.mark_all_read() from public, anon;
grant execute on function public.mark_all_read() to authenticated;

-- Recents is on screen: my missed-call alerts are seen.
create or replace function public.mark_call_alerts_read()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  me text := lower(public.jwt_email());
  v_n integer := 0;
begin
  if me is null or me = '' then
    return 0;
  end if;
  update notifications set read_at = now()
   where recipient_email = me and read_at is null and target ->> 'type' = 'call';
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.mark_call_alerts_read() from public, anon;
grant execute on function public.mark_call_alerts_read() to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Retention: read rows older than any counted text go with the alerts.
-- ---------------------------------------------------------------------------

create or replace function public.prune_notifications()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.notifications where created_at < now() - interval '90 days';
  delete from public.message_reads where read_at < now() - interval '120 days';
$$;
revoke all on function public.prune_notifications() from public, anon, authenticated;

commit;
