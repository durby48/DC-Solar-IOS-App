-- Gusto receipts uploaded by Devon 2026-12-07 (Chase "Payroll pay receipt" CSVs).
-- gross = net + employee taxes; total_withdrawn = Chase withdrawal for wages + taxes (Gusto's own total);
-- owner_gross = owner_net x run gross / run net (same rule as 2026-11-21e_sale_estimate.sql).
begin;
set local app.silent_notify = 'on';
insert into public.payroll_runs (company, period_start, period_end, payday, gross_wages, total_withdrawn, receipt_id, notes, kind, bank_withdrawn_on, reimbursements, owner_net, owner_gross)
values
 ('dc-solar','2026-11-07','2026-11-20','2026-11-27',19184.00,20720.86,'a7918130-b2e7-4c35-9856-82feb7a69ac0',
  'Gusto regular run, 8 people, run 11/03, period Nov 7 – Nov 20. Net 15,424.91 + employee taxes 3,759.09 = gross 19,184.00; withdrawn 20,720.86 (Chase 11/25; receipt tax table says 5,307.59, withdrawals 5,295.95 — withdrawal used).',
  'regular','2026-11-25',0,2899.92,round(2899.92*19184.00/15424.91,2)),
 ('dc-solar','2026-11-21','2026-12-04','2026-12-11',13547.50,14625.92,'20dcc9a4-8627-4cfe-a6ed-43884486b931',
  'Gusto regular run, 8 people, run 11/21, period Nov 21 – Dec 4, Processing. Net 11,305.10 + employee taxes 2,242.40 = gross 13,547.50; withdrawn 14,625.92 (receipt tax table 3,327.44, withdrawals 3,320.82 — withdrawal used).',
  'regular',null,0,2243.42,round(2243.42*13547.50/11305.10,2)),
 ('dc-solar','2026-12-01','2026-12-04','2026-12-08',0,0,'adb5f071-18b8-4a5f-b663-b5b8f9e061c6',
  'Gusto off-cycle "Correction pay", 1 person (Isaiah), run 12/07: reimbursement only — Isaiah''s materials, $9,926.45 (no wages, no taxes). Receipts to be booked to jobs.',
  'off_cycle',null,9926.45,null,null)
on conflict do nothing;
update public.company_settings set payroll_through = '2026-12-04' where company = 'dc-solar' and (payroll_through is null or payroll_through < '2026-12-04');
commit;
