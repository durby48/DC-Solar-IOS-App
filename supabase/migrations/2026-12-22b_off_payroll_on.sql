-- 2026-12-22 — First day a person is no longer on payroll (Devon).
-- The Hours tab forecast projects no future hours for anyone whose
-- off_payroll_on has passed; hours they actually logged still count.
-- Null = still on payroll. Who has left is set by SQL from Devon's PC,
-- not in this public repo.
begin;

alter table public.employees
  add column if not exists off_payroll_on date;

comment on column public.employees.off_payroll_on is
  'First day this person is no longer on payroll (left the company). Null = on payroll.';

commit;
