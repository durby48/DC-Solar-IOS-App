-- Solar proposals (2026-12-14) — an in-house design + pricing tool for
-- commercial and residential systems, started from a lead or customer record
-- in the CRM workspace (app/src/app/solar/*, app/src/lib/solar/*).
--
-- Tables
--   solar_equipment   the equipment catalogue (modules, micro-inverters,
--                     racking, monitoring). Specs are jsonb so a datasheet
--                     value can be corrected without a migration; seeded rows
--                     carry specs.verify = true until someone checks them
--                     against the manufacturer's datasheet.
--   solar_proposals   one proposal: site, usage, design (roof polygons and
--                     module placements), production estimate, pricing and
--                     the customer-facing status. Numbered SP-YY### per
--                     company (the app picks the smallest free number, like
--                     jobs.job_number; the unique key catches a race).
--
-- RLS (same doors as leads, which is where a proposal starts):
--   owner / operator (is_company_admin)       everything
--   sales manager (is_sales_manager)           read / write every proposal
--   sales rep (is_company_sales)               read / write the proposals they
--                                              created, or whose lead is
--                                              assigned to them, or whose
--                                              customer is theirs
--                                              (is_sales_rep_for_customer)
--   crew / viewers                             nothing
--   delete: admins, or the person who created it
--   equipment: every employee reads; admins write.
--
-- Idempotent; re-runnable. Edge function: supabase/functions/solar-production
-- (NREL PVWatts v8; optional secret NREL_API_KEY, else DEMO_KEY).
begin;

-- ---------------------------------------------------------------- touch
create or replace function public.solar_touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------- equipment
create table if not exists public.solar_equipment (
  id          uuid primary key default gen_random_uuid(),
  company     text not null default 'dc-solar',
  kind        text not null check (kind in ('module', 'inverter', 'racking', 'monitoring', 'other')),
  brand       text not null default '',
  model       text not null,
  -- Datasheet values. module: watts, length_mm, width_mm, weight_kg, voc, isc,
  -- vmp, imp, efficiency, temp_coeff_pmax (per °C, fraction). inverter:
  -- modules_per_unit, max_ac_va, max_units_per_20a_branch_240v / _208v,
  -- cec_eff. racking: tilt, orientation ('south' | 'east_west'),
  -- module_orientation ('portrait' | 'landscape'), row_gap_mm, row_pitch_mm,
  -- ballast_psf_typ, blocks_per_field_bay_max, design_note.
  -- verify = true: not yet checked against the datasheet.
  specs       jsonb not null default '{}'::jsonb,
  unit_cost   numeric,
  unit        text not null default 'each',
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists solar_equipment_company_kind_model_key
  on public.solar_equipment (company, kind, model);

drop trigger if exists solar_equipment_touch on public.solar_equipment;
create trigger solar_equipment_touch before update on public.solar_equipment
  for each row execute function public.solar_touch_updated_at();

-- Datasheet values checked 2026-12-14 (verify = false); entries still marked
-- verify = true need a datasheet check before they are relied on.
insert into public.solar_equipment (company, kind, brand, model, specs, unit) values
  ('dc-solar', 'module', 'Jinko Solar', 'JKM440N-54HL4R-B',
   '{"name": "Tiger Neo 440 W all-black", "cells": "54-cell N-type monofacial", "watts": 440,
     "length_mm": 1762, "width_mm": 1134, "depth_mm": 30, "weight_kg": 21.0,
     "vmp": 32.99, "imp": 13.34, "voc": 39.57, "isc": 13.80, "efficiency": 0.2202,
     "temp_coeff_pmax": -0.0029, "temp_coeff_voc": -0.0025, "max_system_v": 1000,
     "warranty_product_yr": 25, "warranty_power_yr": 30,
     "warranty_power_text": "1% first-year degradation, 0.40% a year after, 87.4% at year 30",
     "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'inverter', 'APsystems', 'DS3-L',
   '{"type": "dual-module microinverter", "modules_per_unit": 2, "max_ac_va": 768,
     "nominal_ac_v_options": [208, 240],
     "max_units_per_20a_branch_240v": 5, "max_units_per_20a_branch_208v": 4,
     "max_units_per_30a_branch_240v": 7, "max_units_per_30a_branch_208v": 6,
     "max_input_current_a": 18, "max_input_isc_a": 22.5, "mppt_v": [28, 45], "max_dc_v": 60,
     "cec_eff": 0.97, "warranty_yr": 25, "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'inverter', 'APsystems', 'QT2',
   '{"type": "four-module three-phase microinverter (true 3-phase 208 V services)", "modules_per_unit": 4,
     "max_ac_va": 1728, "nominal_ac_v_options": [208], "verify": true}'::jsonb, 'each'),
  ('dc-solar', 'monitoring', 'APsystems', 'ECU-C',
   '{"type": "commercial energy communication unit with consumption CTs", "max_micros": 80, "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'monitoring', 'APsystems', 'ECU-R',
   '{"type": "residential energy communication unit", "max_micros": 80, "verify": true}'::jsonb, 'each'),
  ('dc-solar', 'other', 'APsystems', 'Y3 AC bus cable 12 AWG',
   '{"per": "one drop per microinverter", "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'other', 'APsystems', 'AC bus end cap',
   '{"per": "one per branch circuit", "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'racking', 'Unirac', 'RM10 EVO',
   '{"type": "ballasted flat roof", "tilt": 10, "orientation": "south", "module_orientation": "landscape",
     "row_gap_mm": 330, "row_pitch_mm": 1447,
     "ballast_block": "4 x 8 x 16 in cap block, about 26 to 38 lb", "ballast_block_lb": 32,
     "blocks_per_field_bay_max": 3.5, "blocks_per_north_bay_max": 4, "ballast_psf_typ": 4,
     "design_note": "Unirac U-Builder ballast report required before install.",
     "verify": false}'::jsonb, 'each'),
  ('dc-solar', 'racking', 'IronRidge', 'BX',
   '{"type": "ballasted flat roof", "tilt": 10, "tilt_options": [5, 10], "orientation": "south",
     "module_orientation": "landscape",
     "design_note": "IronRidge Design Assistant ballast layout required before install.",
     "verify": true}'::jsonb, 'each')
on conflict (company, kind, model) do nothing;

-- ---------------------------------------------------------------- proposals
create table if not exists public.solar_proposals (
  id               uuid primary key default gen_random_uuid(),
  company          text not null default 'dc-solar',
  proposal_number  text not null,
  title            text not null default '',
  lead_id          uuid references public.leads (id) on delete set null,
  customer_id      uuid references public.customers (id) on delete set null,
  job_id           uuid references public.jobs (id) on delete set null,
  status           text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'declined')),
  -- { address, lat, lng, utility, rate_per_kwh, building_notes, customer_name, ... }
  site             jsonb not null default '{}'::jsonb,
  -- { monthly_kwh: [12], monthly_bill: [12], avg_bill, annual_kwh, input: 'kwh' | 'bill' | 'average' }
  usage            jsonb not null default '{}'::jsonb,
  -- { roof_areas: [...], module_id, inverter_id, racking_id, monitoring_id, totals }
  design           jsonb not null default '{}'::jsonb,
  -- { source: 'pvwatts' | 'fallback', ac_monthly: [12], ac_annual, specific_yield, assumptions }
  production       jsonb not null default '{}'::jsonb,
  -- { price_per_watt, adders, discounts, itc_enabled, itc_pct, macrs_enabled, ... totals }
  pricing          jsonb not null default '{}'::jsonb,
  notes            text,
  created_by       text default (auth.jwt() ->> 'email'),
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index if not exists solar_proposals_company_number_key
  on public.solar_proposals (company, proposal_number);
create index if not exists solar_proposals_lead_idx on public.solar_proposals (lead_id) where lead_id is not null;
create index if not exists solar_proposals_customer_idx on public.solar_proposals (customer_id) where customer_id is not null;
create index if not exists solar_proposals_updated_idx on public.solar_proposals (company, updated_at desc);

drop trigger if exists solar_proposals_touch on public.solar_proposals;
create trigger solar_proposals_touch before update on public.solar_proposals
  for each row execute function public.solar_touch_updated_at();

-- A sales rep's proposal: theirs by authorship, by the lead, or by the customer.
create or replace function public.is_solar_proposal_rep(p_created_by text, p_lead uuid, p_customer uuid)
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select
    (p_created_by is not null and lower(p_created_by) = lower(auth.jwt() ->> 'email'))
    or (p_lead is not null and exists (
          select 1 from leads l
           where l.id = p_lead and l.assigned_to is not null
             and lower(l.assigned_to) = lower(auth.jwt() ->> 'email')))
    or (p_customer is not null and public.is_sales_rep_for_customer(p_customer));
$$;

-- ---------------------------------------------------------------- RLS
alter table public.solar_equipment enable row level security;
alter table public.solar_proposals enable row level security;

revoke all on public.solar_equipment, public.solar_proposals from anon, authenticated;
grant select, insert, update, delete on public.solar_equipment to authenticated;
grant select, insert, update, delete on public.solar_proposals to authenticated;
revoke all on function public.is_solar_proposal_rep(text, uuid, uuid) from public, anon;
grant execute on function public.is_solar_proposal_rep(text, uuid, uuid) to authenticated;

-- equipment
drop policy if exists solar_equipment_staff_read on public.solar_equipment;
create policy solar_equipment_staff_read on public.solar_equipment for select to authenticated
  using (public.is_company_staff(company));

drop policy if exists solar_equipment_admin_write on public.solar_equipment;
create policy solar_equipment_admin_write on public.solar_equipment for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

-- proposals: admins
drop policy if exists solar_proposals_admin_all on public.solar_proposals;
create policy solar_proposals_admin_all on public.solar_proposals for all to authenticated
  using (public.is_company_admin(company)) with check (public.is_company_admin(company));

-- proposals: sales manager (every proposal, like every lead)
drop policy if exists solar_proposals_manager_select on public.solar_proposals;
create policy solar_proposals_manager_select on public.solar_proposals for select to authenticated
  using (public.is_sales_manager(company));
drop policy if exists solar_proposals_manager_insert on public.solar_proposals;
create policy solar_proposals_manager_insert on public.solar_proposals for insert to authenticated
  with check (public.is_sales_manager(company));
drop policy if exists solar_proposals_manager_update on public.solar_proposals;
create policy solar_proposals_manager_update on public.solar_proposals for update to authenticated
  using (public.is_sales_manager(company)) with check (public.is_sales_manager(company));

-- proposals: sales reps (their own)
drop policy if exists solar_proposals_rep_select on public.solar_proposals;
create policy solar_proposals_rep_select on public.solar_proposals for select to authenticated
  using (public.is_company_sales(company) and public.is_solar_proposal_rep(created_by, lead_id, customer_id));
drop policy if exists solar_proposals_rep_insert on public.solar_proposals;
create policy solar_proposals_rep_insert on public.solar_proposals for insert to authenticated
  with check (
    public.is_company_sales(company)
    and created_by is not null and lower(created_by) = lower(auth.jwt() ->> 'email')
    and (lead_id is null or public.is_solar_proposal_rep(null, lead_id, null))
    and (customer_id is null or public.is_sales_rep_for_customer(customer_id))
  );
drop policy if exists solar_proposals_rep_update on public.solar_proposals;
create policy solar_proposals_rep_update on public.solar_proposals for update to authenticated
  using (public.is_company_sales(company) and public.is_solar_proposal_rep(created_by, lead_id, customer_id))
  with check (public.is_company_sales(company) and public.is_solar_proposal_rep(created_by, lead_id, customer_id));

-- proposals: delete (admins via admin_all; the author otherwise)
drop policy if exists solar_proposals_author_delete on public.solar_proposals;
create policy solar_proposals_author_delete on public.solar_proposals for delete to authenticated
  using (public.is_company_staff(company) and created_by is not null
         and lower(created_by) = lower(auth.jwt() ->> 'email'));

commit;

-- RLS proof to run after applying (CLAUDE.md: simulate the user, both directions):
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<an owner/operator>","role":"authenticated"}';
--   select count(*) from public.solar_equipment;                 -- expect 9
--   insert into public.solar_proposals (proposal_number, title) values ('SP-26999', 'probe') returning id;
--   rollback;
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<the sales manager>","role":"authenticated"}';
--   select count(*) from public.solar_proposals;                 -- expect every proposal
--   rollback;
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<a sales rep>","role":"authenticated"}';
--   select count(*) from public.solar_proposals;                 -- expect only theirs
--   insert into public.solar_proposals (proposal_number, lead_id) values ('SP-26998', '<someone else''s lead>');
--                                                                -- expect an RLS error
--   rollback;
--   begin; set local role authenticated;
--   set local request.jwt.claims = '{"email":"<a crew login>","role":"authenticated"}';
--   select count(*) from public.solar_proposals;                 -- expect 0
--   insert into public.solar_proposals (proposal_number) values ('SP-26997');  -- expect an RLS error
--   rollback;
