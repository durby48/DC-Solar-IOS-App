-- CRM tags (2026-12-28, Devon).
--
-- Every person in the CRM shows two tags in the list:
--   tag_type     what kind of contact: Lead, Customer, Referral Network, Cold Call
--   tag_service  what the work is: New Install, D&R, Solar Shield, Service Call
--
-- `crm_tags` is the pick list, and it grows: the owner types a new tag on any
-- record and it is there for everyone. The records keep the tag as TEXT, so a
-- record still reads correctly if a tag is ever removed from the pick list.
--
-- On the record: NULL = automatic (the app works it out from the record, see
-- app/src/lib/crmTags.ts), '' = "no tag" picked on purpose.
--
-- Additive only. Nobody gains sight of a lead or customer they could not see:
-- the two new columns live on rows that already have their own policies.

begin;

create table if not exists public.crm_tags (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  company text not null default 'dc-solar',
  kind text not null check (kind in ('type', 'service')),
  label text not null check (length(btrim(label)) between 1 and 40),
  sort integer not null default 100,
  created_by text
);

-- "solar shield" and "Solar Shield" are the same tag.
create unique index if not exists crm_tags_label_key
  on public.crm_tags (company, kind, lower(btrim(label)));

alter table public.crm_tags enable row level security;

-- Any employee may read the pick list (it holds no customer data).
drop policy if exists crm_tags_staff_read on public.crm_tags;
create policy crm_tags_staff_read on public.crm_tags
  for select to authenticated
  using (public.is_company_staff(company));

-- Owners/operators and the sales manager add tags, under their own name.
drop policy if exists crm_tags_office_insert on public.crm_tags;
create policy crm_tags_office_insert on public.crm_tags
  for insert to authenticated
  with check (
    (public.is_company_admin(company) or public.is_sales_manager(company))
    and created_by = public.jwt_email()
  );

revoke all on public.crm_tags from anon;
grant select, insert on public.crm_tags to authenticated;

insert into public.crm_tags (kind, label, sort) values
  ('type', 'Lead', 10),
  ('type', 'Customer', 20),
  ('type', 'Referral Network', 30),
  ('type', 'Cold Call', 40),
  ('service', 'New Install', 10),
  ('service', 'D&R', 20),
  ('service', 'Solar Shield', 30),
  ('service', 'Service Call', 40)
on conflict do nothing;

alter table public.leads
  add column if not exists tag_type text,
  add column if not exists tag_service text;

alter table public.customers
  add column if not exists tag_type text,
  add column if not exists tag_service text;

commit;
