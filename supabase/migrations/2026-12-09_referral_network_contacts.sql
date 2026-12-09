-- Referral network contacts (2026-12-09, Devon).
--
-- Devon's networking group roster (54 members, Dec 9 2026) goes into the CRM as
-- a new kind of contact, "Referral network", listed alongside customers, leads
-- and prospects. They live in `customers` so texting, calling, notes, tasks and
-- the detail page all work unchanged; `contact_type` keeps them out of the
-- Customers lens/counts and gives them their own lens.
--
--   contact_type   'customer' (default, every existing row) | 'referral_network'
--   business_name  the company the person represents (referral partners only)
--
-- Referral rows are inserted with geocoded_address = address and
-- geocode_status = 'skipped', so geocode-addresses never places them on the
-- Lead map and the storm-hit job never lists a business partner as a customer
-- hit by hail. Additive only: no existing row, policy or function changes.

begin;

alter table public.customers
  add column if not exists contact_type text not null default 'customer',
  add column if not exists business_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.customers'::regclass and conname = 'customers_contact_type_check'
  ) then
    alter table public.customers
      add constraint customers_contact_type_check
      check (contact_type in ('customer', 'referral_network'));
  end if;
end $$;

create index if not exists customers_contact_type_idx
  on public.customers (company, contact_type)
  where contact_type <> 'customer';

commit;
