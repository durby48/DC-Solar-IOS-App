-- 2026-12-22 — Salaried hours per pay period (Devon).
-- The Hours tab payroll forecast assumes the owners are paid a fixed number of
-- hours every two-week period (80) whatever they log, as Gusto pays them.
-- Null = hourly (paid for logged hours). Which people are salaried is set by
-- SQL from Devon's PC, not in this public repo.
begin;

alter table public.employees
  add column if not exists salary_period_hours numeric;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'employees_salary_period_hours_range'
  ) then
    alter table public.employees
      add constraint employees_salary_period_hours_range
      check (salary_period_hours is null or (salary_period_hours > 0 and salary_period_hours <= 200));
  end if;
end $$;

comment on column public.employees.salary_period_hours is
  'Hours paid every two-week pay period regardless of logged hours (salaried). Null = hourly.';

commit;
