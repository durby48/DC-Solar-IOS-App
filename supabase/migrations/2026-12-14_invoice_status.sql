-- Invoice send status (2026-12-14, Devon: "build out something in the DC Solar
-- iOS app so we can toggle and say that invoices have been sent, or they're
-- pending, or they're drafted").
--
-- BEFORE: every app-made invoice was inserted with status 'draft' and nothing
-- ever moved it, so 57 invoices said "draft" even when paid; status meant
-- nothing for invoices.
--
-- AFTER: an invoice row (finance_entries type 'invoice') carries one of
--   'draft'    Drafted        written, not sent to the customer
--   'sent'     Sent           sent to the customer (sent_at stamped)
--   'pending'  Pending        sent and waiting on payment
-- 'void' and 'recorded' keep their old meaning and are left alone. "Paid" is
-- NOT stored: the app derives it from the job's payment rows, so it can never
-- disagree with the money.
--
-- 1. `sent_at timestamptz` — when the invoice was marked Sent (null = never,
--    or moved back to Drafted).
-- 2. finance_entries had NO check constraint on status when this was written
--    (pg_constraint, 2026-12-14), so 'sent' / 'pending' already insert fine.
--    If a `finance_entries_status_check` exists by the time this runs, it is
--    replaced by one that also allows 'sent' and 'pending'.
--
-- Additive and idempotent: no row is updated. Writes stay admin-only through
-- the existing fin_admin_update policy. Changing status fires the existing
-- finance_entries_qbo_sync_upd trigger; qbo-sync fingerprints amount + lines
-- only, so a status-only change is a no-op there.

begin;

alter table public.finance_entries
  add column if not exists sent_at timestamptz;

comment on column public.finance_entries.sent_at is
  'Invoices: when the invoice was marked Sent in the app (null = never sent, or moved back to draft).';

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.finance_entries'::regclass
      and conname = 'finance_entries_status_check'
  ) then
    alter table public.finance_entries drop constraint finance_entries_status_check;
    alter table public.finance_entries add constraint finance_entries_status_check
      check (status is null or status = any (array[
        'recorded', 'draft', 'accepted', 'void', 'sent', 'pending'
      ]::text[]));
  end if;
end $$;

comment on column public.finance_entries.status is
  'recorded / draft / accepted / void. Invoices also: sent / pending (send status, set in the app). Paid is derived from payments, never stored.';

commit;
