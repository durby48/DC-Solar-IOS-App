-- Greentech 11/18 $4,735.15 (Isaiah card, reimbursed in Dec 8 Gusto off-cycle adb5f071) → DC-26062 (Devon, 2026-12-07).
begin;
set local app.silent_notify = 'on';
insert into public.finance_entries (company, type, direction, amount, currency, counterparty, description, occurred_on, status, extracted, job_id, customer_id, paid_from_bank)
select 'dc-solar','expense','out', 4735.15, 'USD', '(PC) 3584 Greentech Renewables', 'Solar materials (Isaiah card, reimbursed in Dec 8 payroll)', '2026-11-18', 'recorded',
  jsonb_build_object('source','devon-chat-receipt-2026-12-07','book_account','job_materials','reimbursed',true,'needs_reimbursed',true,
    'paid_via_payroll','adb5f071-18b8-4a5f-b663-b5b8f9e061c6',
    'reimbursement', jsonb_build_object('from','bank','batch','payroll-adb5f071','total',9926.45,'method','Gusto payroll','paid_on','2026-12-08')),
  j.id, j.customer_id, false
from public.jobs j where j.job_number='DC-26062' and j.company='dc-solar'
and not exists (select 1 from public.finance_entries f where f.company='dc-solar' and f.amount=4735.15 and f.occurred_on='2026-11-18' and f.extracted->>'paid_via_payroll'='adb5f071-18b8-4a5f-b663-b5b8f9e061c6');
commit;
