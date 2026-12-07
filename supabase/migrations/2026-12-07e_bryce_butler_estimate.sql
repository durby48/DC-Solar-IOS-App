-- New customer Bryce Butler + job + estimate from Greentech quote Q1067246 rev 005 (Devon, 2026-12-07). Tax per the quote: $0.
begin;
with c as (
  insert into public.customers (company, name, email, phone, address)
  select 'dc-solar', 'Bryce Butler', 'Bryce.butler1@gmail.com', '(913) 575-4889', '9002 Lees Summit Road, Kansas City, MO'
  where not exists (select 1 from public.customers where company='dc-solar' and lower(email)=lower('Bryce.butler1@gmail.com'))
  returning id
), cid as (select id from c union all select id from public.customers where company='dc-solar' and lower(email)=lower('Bryce.butler1@gmail.com') limit 1),
j as (
  insert into public.jobs (company, name, description, status, stage, address, customer_id, job_number, job_type, module_count, module_watts)
  select 'dc-solar', 'Install 9002 Lees Summit Rd, Kansas City, MO (20 Modules)', 'Ground-mount install: 20x ZNShine 440W bifacial, Enphase IQ8P, IronRidge/SunModo racking. Materials per Greentech quote Q1067246.', 'active', 'Pending Estimate', '9002 Lees Summit Road, Kansas City, MO', (select id from cid), 'DC-26065', 'Install', 20, 440
  where not exists (select 1 from public.jobs where company='dc-solar' and job_number='DC-26065')
  returning id, customer_id
)
insert into public.finance_entries (company, type, direction, amount, currency, counterparty, description, occurred_on, status, job_id, customer_id, document_number, line_items, notes, document_meta)
select 'dc-solar','estimate','in',14813.28,'USD','Bryce Butler','Estimate DC-26065-Estimate', current_date, 'draft', j.id, j.customer_id, 'DC-26065-Estimate', '[{"qty": 40, "name": "Enphase IQ8P microinverter 480VA (IQ8P-72-2-US)", "rate": 220.24, "description": null}, {"qty": 1, "name": "Enphase IQ Combiner 5 w/ Gateway & hold down (X-IQ-AM1-240-5-HDK)", "rate": 787.76, "description": null}, {"qty": 1, "name": "Mersen 150A 250V RK5 time-delay fuse (TR150R)", "rate": 36.74, "description": null}, {"qty": 4, "name": "SunModo ground anchor screw auger 63\" (GRSCREW-63)", "rate": 147.7, "description": null}, {"qty": 2, "name": "IronRidge ground mount bonded rail connector 2\" (GM-BRC2-01-M1)", "rate": 33.13, "description": null}, {"qty": 16, "name": "IronRidge CAMO hidden universal end clamp (CAMO-01-M1)", "rate": 13.33, "description": null}, {"qty": 16, "name": "IronRidge UFO universal module clamp, black (UFO-CL-01-B1)", "rate": 6.83, "description": null}, {"qty": 16, "name": "IronRidge UFO end clamp 30-40mm, black (UFO-END-01-B1)", "rate": 8.88, "description": null}, {"qty": 4, "name": "IronRidge XR100 rail 168\" (14 ft), mill (XR-100-168M)", "rate": 109.7, "description": null}, {"qty": 10, "name": "IronRidge XR100 end cap (XR-100-CAP01-B1)", "rate": 4.3, "description": null}, {"qty": 20, "name": "ZNShine 440W N-type TOPCon bifacial module (ZXM7-UHLDD108-440)", "rate": 129.8, "description": null}, {"qty": 12, "name": "SunModo SMR100 rail 185\", mill (SMR100-185-M-US)", "rate": 44.45, "description": null}, {"qty": 20, "name": "SunModo SMR mid clamp pop-on, black (CLMP-MID-SMR-B-US)", "rate": 6.48, "description": null}, {"qty": 20, "name": "SunModo SMR end clamp pop-on, black (CLMP-END-SMR-B-US)", "rate": 5.19, "description": null}, {"qty": 24, "name": "Chemlink M-1 structural adhesive/sealant 10.1 oz, gray (F1270GR)", "rate": 8.87, "description": null}]'::jsonb,
  'Pricing per Greentech quote Q1067246 rev 005 (11/12/26, valid to 12/12/26). Shipping not included.', '{"tax": null, "totals": {"tax": 0, "total": 14813.28, "discount": 0, "subtotal": 14813.28}, "discount": 0, "pdf_state": "stale", "valid_until": "2026-12-12", "customer_snapshot": {"name": "Bryce Butler", "email": "Bryce.butler1@gmail.com", "phone": "(913) 575-4889", "address": "9002 Lees Summit Road, Kansas City, MO"}}'::jsonb
from j;
commit;
