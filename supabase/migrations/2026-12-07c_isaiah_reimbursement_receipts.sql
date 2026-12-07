-- Isaiah's materials receipts reimbursed in the Dec 8 Gusto off-cycle run (receipt adb5f071, $9,926.45),
-- sent by Devon 2026-12-07. Job = the job worked that day (employee_hours). Greentech 11/18 waits for Devon
-- (DC-26042 and DC-26062 were both worked that day).
begin;
set local app.silent_notify = 'on';
insert into public.finance_entries (company, type, direction, amount, currency, counterparty, description, occurred_on, status, extracted, job_id, customer_id, paid_from_bank)
select 'dc-solar','expense','out', v.amount, 'USD', v.vendor, v.descr, v.d::date, 'recorded',
  jsonb_build_object('source','devon-chat-receipt-2026-12-07','book_account',v.acct,'reimbursed',true,'needs_reimbursed',true,
    'paid_via_payroll','adb5f071-18b8-4a5f-b663-b5b8f9e061c6',
    'reimbursement', jsonb_build_object('from','bank','batch','payroll-adb5f071','total',9926.45,'method','Gusto payroll','paid_on','2026-12-08')),
  j.id, j.customer_id, false
from (values
  (3446.74,'Van Meter Inc - Kansas','Electrical materials (Isaiah card, reimbursed in Dec 8 payroll)','2026-11-16','job_materials','DC-26042'),
  (172.39,'Home Depot #3006 Independence','DeWalt drill bits x2 + 10x 3/4" EMT conduit (reimbursed in Dec 8 payroll)','2026-11-27','job_materials','DC-26053'),
  (32.98,'City Electric Supply (Merriam)','10x 3/4" raintight steel comp conn + 2x LB75 conduit body (reimbursed in Dec 8 payroll)','2026-11-30','job_materials','DC-26042')
) as v(amount,vendor,descr,d,acct,job)
join public.jobs j on j.job_number = v.job and j.company = 'dc-solar'
where not exists (select 1 from public.finance_entries f where f.company='dc-solar' and f.amount=v.amount and f.occurred_on=v.d::date and f.extracted->>'paid_via_payroll'='adb5f071-18b8-4a5f-b663-b5b8f9e061c6');
commit;
