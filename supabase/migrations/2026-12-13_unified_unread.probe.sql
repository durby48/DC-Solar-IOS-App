-- PROBE for 2026-12-13_unified_unread.sql — NOT a migration. Every block
-- rolls back. Run each block on its own (Management API /database/query, or
-- scripts\db\query.ps1 -File) AFTER the migration is applied, and read the
-- result of the last select in each block.
--
-- People: Devon (owner) = devonsd311@gmail.com. Ken Crum is looked up by
-- display name (his login email is not in the repo) — if that select comes
-- back null, put his email in by hand. Crew = test-crew@dcsolarkc.com
-- (viewer). The claims are set BEFORE `set local role authenticated`, while
-- the employees lookup can still see every row.
--
-- Expected:
--   A  Devon sees only his own read rows / alerts (others_* = 0) although
--      Ken has rows; inserting a read row for someone else is refused;
--      after mark_all_read Devon's total is 0 and Ken's before/after
--      numbers are identical.
--   B  The same for Ken (others_visible = 0, Devon's before = after).
--   C  Crew: 0 read rows visible, 0 unread texts, cannot insert one.
--   D  anon: permission denied on the table and on every function.
--   E  Per-person: Devon reading a thread does not clear it for Ken.

-- ---------------------------------------------------------------------------
-- A. Devon
-- ---------------------------------------------------------------------------
begin;
-- seed (as the owner of the database): one read row for Ken on the newest
-- inbound text, so there IS somebody else's row to leak.
insert into public.message_reads (message_id, email)
select m.id, lower(e.email)
  from public.messages m, public.employees e
 where m.direction = 'in' and m.channel = 'sms' and e.display_name ilike 'ken crum%'
 order by m.created_at desc limit 1
on conflict do nothing;
select 'A ken before (as db owner)' as who,
       (select count(*) from public.message_reads r join public.employees e on lower(e.email) = r.email
         where e.display_name ilike 'ken crum%') as ken_read_rows,
       (select count(*) from public.notifications n join public.employees e on lower(e.email) = n.recipient_email
         where e.display_name ilike 'ken crum%' and n.read_at is null) as ken_unread_alerts;
select set_config('request.jwt.claims',
  json_build_object('email', (select email from public.employees where lower(email) = 'devonsd311@gmail.com' limit 1),
                    'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare ok boolean := false;
begin
  begin
    insert into public.message_reads (message_id, email)
    select id, 'someone-else@example.com' from public.messages limit 1;
  exception when others then ok := true;
  end;
  raise notice 'A insert for someone else refused: %', ok;
end $$;
select 'A devon' as who,
       (select count(*) from public.message_reads where email <> lower(public.jwt_email())) as others_visible,
       (select count(*) from public.notifications where recipient_email <> lower(public.jwt_email())) as others_alerts_visible,
       (public.my_unread() ->> 'total')::int as total_before;
select 'A mark all' as who, public.mark_all_read() as marked;
-- (a separate statement: my_unread() is STABLE and sees its statement's snapshot)
select 'A devon after' as who, (public.my_unread() ->> 'total')::int as total_after;   -- expect 0
reset role;
-- expect the same two numbers as "A ken before"
select 'A ken after (as db owner)' as who,
       (select count(*) from public.message_reads r join public.employees e on lower(e.email) = r.email
         where e.display_name ilike 'ken crum%') as ken_read_rows,
       (select count(*) from public.notifications n join public.employees e on lower(e.email) = n.recipient_email
         where e.display_name ilike 'ken crum%' and n.read_at is null) as ken_unread_alerts;
rollback;

-- ---------------------------------------------------------------------------
-- B. Ken (sales manager / admin — whichever he is now)
-- ---------------------------------------------------------------------------
begin;
insert into public.message_reads (message_id, email)
select m.id, 'devonsd311@gmail.com'
  from public.messages m
 where m.direction = 'in' and m.channel = 'sms'
 order by m.created_at desc limit 1
on conflict do nothing;
select 'B devon before (as db owner)' as who,
       (select count(*) from public.message_reads where email = 'devonsd311@gmail.com') as devon_read_rows;
select set_config('request.jwt.claims',
  json_build_object('email', (select email from public.employees where display_name ilike 'ken crum%' limit 1),
                    'role', 'authenticated')::text, true);
set local role authenticated;
select 'B ken' as who,
       public.jwt_email() as acting_as,
       (select count(*) from public.message_reads where email <> lower(public.jwt_email())) as others_visible,
       (public.my_unread() ->> 'total')::int as total_before,
       jsonb_array_length(public.my_unread() -> 'texts') as unread_texts_before;
select 'B mark all' as who, public.mark_all_read() as marked;
select 'B ken after' as who, (public.my_unread() ->> 'total')::int as total_after;      -- expect 0
reset role;
-- expect the same number as "B devon before"
select 'B devon after (as db owner)' as who,
       (select count(*) from public.message_reads where email = 'devonsd311@gmail.com') as devon_read_rows;
rollback;

-- ---------------------------------------------------------------------------
-- C. Crew (viewer)
-- ---------------------------------------------------------------------------
begin;
select set_config('request.jwt.claims',
  json_build_object('email', 'test-crew@dcsolarkc.com', 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
declare ok boolean := false;
begin
  begin
    insert into public.message_reads (message_id, email)
    select id, 'test-crew@dcsolarkc.com' from public.messages limit 1;
    -- messages RLS shows crew nothing, so the select finds no row; force one:
    insert into public.message_reads (message_id, email)
    values (gen_random_uuid(), 'test-crew@dcsolarkc.com');
  exception when others then ok := true;
  end;
  raise notice 'C crew insert refused: %', ok;
end $$;
select 'C crew' as who,
       (select count(*) from public.message_reads) as read_rows_visible,
       jsonb_array_length(public.my_unread() -> 'texts') as unread_texts,
       public.mark_thread_read(null, null, null, '+18165550123', null) as marked;
rollback;

-- ---------------------------------------------------------------------------
-- D. anon
-- ---------------------------------------------------------------------------
begin;
set local role anon;
do $$
declare t text; denied int := 0;
begin
  foreach t in array array[
    'select count(*) from public.message_reads',
    'select public.my_unread()',
    'select public.mark_all_read()',
    'select public.mark_call_alerts_read()',
    'select public.set_alerts_read(array[gen_random_uuid()], true)',
    'select public.mark_thread_read(gen_random_uuid(), null, null, null, null)',
    'select public.unread_badge_for(''devonsd311@gmail.com'')'
  ] loop
    begin
      execute t;
      raise notice 'D NOT DENIED: %', t;
    exception when insufficient_privilege then denied := denied + 1;
    end;
  end loop;
  raise notice 'D anon denied % of 7', denied;
end $$;
rollback;

-- authenticated may not call the service-role badge function either.
begin;
select set_config('request.jwt.claims',
  json_build_object('email', 'devonsd311@gmail.com', 'role', 'authenticated')::text, true);
set local role authenticated;
do $$
begin
  perform public.unread_badge_for('devonsd311@gmail.com');
  raise notice 'D2 NOT DENIED: authenticated called unread_badge_for';
exception when insufficient_privilege then raise notice 'D2 authenticated denied unread_badge_for: true';
end $$;
rollback;

-- ---------------------------------------------------------------------------
-- E. Per person: Devon reads a thread, Ken's unread is unchanged
-- ---------------------------------------------------------------------------
begin;
-- the newest inbound text on a customer: make it unread for both
create temp table probe_t on commit drop as
select m.id, m.customer_id, m.created_at from public.messages m
 where m.direction = 'in' and m.channel = 'sms' and m.customer_id is not null
 order by m.created_at desc limit 1;
grant select on probe_t to authenticated;
delete from public.message_reads where message_id in (select id from probe_t);
select set_config('request.jwt.claims',
  json_build_object('email', (select email from public.employees where lower(email) = 'devonsd311@gmail.com' limit 1),
                    'role', 'authenticated')::text, true);
set local role authenticated;
select 'E devon reads' as who,
       public.mark_thread_read((select customer_id from probe_t), null, null, null, now()) as marked;
reset role;
select 'E after' as who,
       (select count(*) from public.message_reads r join probe_t p on p.id = r.message_id
         where r.email = 'devonsd311@gmail.com') as devon_read_it,           -- expect 1
       (select count(*) from public.message_reads r join probe_t p on p.id = r.message_id
          join public.employees e on lower(e.email) = r.email
         where e.display_name ilike 'ken crum%') as ken_read_it,              -- expect 0
       public.unread_badge_for((select email from public.employees where display_name ilike 'ken crum%' limit 1)) as ken_badge;
rollback;
