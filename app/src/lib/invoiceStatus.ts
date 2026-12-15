/**
 * Invoice send status (2026-12-14, Devon: "toggle and say that invoices have
 * been sent, or they're pending, or they're drafted").
 *
 * Lives on `finance_entries.status` for type 'invoice':
 *   'draft'    Drafted   written, not sent to the customer (what the builder inserts)
 *   'sent'     Sent      sent to the customer (stamps `sent_at`)
 *   'pending'  Pending   sent, waiting on payment
 * 'void' and 'recorded' keep their old meaning and are never rewritten here:
 * a 'recorded' invoice (imported before the builder existed) simply shows no
 * active segment until someone picks one.
 *
 * "Paid" is DERIVED, never stored: when the job's payments cover the invoice's
 * amount — the same rule the ledger's "Paid in full" check uses — the toggle
 * gives way to a Paid badge, so the status can never contradict the money.
 *
 * Migration: supabase/migrations/2026-12-14_invoice_status.sql (adds
 * `sent_at`). Writes are admin-only through the fin_admin_update policy.
 */

import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';

export type InvoiceSendStatus = 'draft' | 'sent' | 'pending';

export const INVOICE_SEND_STATUSES: readonly { key: InvoiceSendStatus; label: string }[] = [
  { key: 'draft', label: 'Drafted' },
  { key: 'sent', label: 'Sent' },
  { key: 'pending', label: 'Pending' },
];

export function invoiceStatusLabel(status: InvoiceSendStatus): string {
  return INVOICE_SEND_STATUSES.find((s) => s.key === status)?.label ?? status;
}

/** The row's send status, or null for 'recorded' / 'void' / anything unknown. */
export function invoiceSendStatus(status: string | null | undefined): InvoiceSendStatus | null {
  return status === 'draft' || status === 'sent' || status === 'pending' ? status : null;
}

/**
 * Does this invoice row get the Drafted / Sent / Pending toggle? Only real
 * invoice documents: the document-less "Contract value" rows are adjustments
 * nobody sends, and void rows are cancelled.
 */
export function hasSendStatus(entry: {
  type: string;
  status?: string | null;
  document_number?: string | null;
}): boolean {
  return entry.type === 'invoice' && entry.document_number != null && entry.status !== 'void';
}

/** Paid = the job's payments cover this invoice's amount (zero-amount rows never count). */
export function isInvoicePaid(invoiceAmount: number, paidOnJob: number): boolean {
  return invoiceAmount > 0 && paidOnJob >= invoiceAmount - 0.005;
}

export type SetInvoiceStatusResult = { ok: true } | { ok: false; message: string };

const DENIED_MESSAGE = 'Only an owner or operator can change an invoice status.';

/** PostgREST / Postgres "that column does not exist" — the migration is not applied yet. */
function isMissingColumn(error: { code?: string; message?: string }): boolean {
  return (
    error.code === 'PGRST204' ||
    error.code === '42703' ||
    /sent_at/i.test(error.message ?? '')
  );
}

async function writeStatus(
  id: string,
  fields: Record<string, unknown>,
): Promise<{ error: { code?: string; message?: string } | null; rows: number }> {
  const { data, error } = await supabase
    .from('finance_entries')
    .update(fields)
    .eq('company', COMPANY)
    .eq('id', id)
    .eq('type', 'invoice')
    .select('id');
  return { error, rows: data?.length ?? 0 };
}

/**
 * Set an invoice's send status as the signed-in user. 'sent' stamps `sent_at`,
 * 'draft' clears it, 'pending' leaves it alone (pending implies it went out).
 * If `sent_at` is not there yet (migration not applied) the status is still
 * saved without it. Never throws.
 */
export async function setInvoiceStatus(
  id: string,
  status: InvoiceSendStatus,
): Promise<SetInvoiceStatusResult> {
  try {
    const stamp =
      status === 'sent'
        ? { sent_at: new Date().toISOString() }
        : status === 'draft'
          ? { sent_at: null }
          : {};
    let result = await writeStatus(id, { status, ...stamp });
    if (result.error && 'sent_at' in stamp && isMissingColumn(result.error)) {
      result = await writeStatus(id, { status });
    }
    if (result.error) {
      if (result.error.code === '42501') return { ok: false, message: DENIED_MESSAGE };
      return { ok: false, message: `Could not update the invoice: ${result.error.message}` };
    }
    // RLS turns a denied update into zero rows rather than an error.
    if (result.rows === 0) return { ok: false, message: DENIED_MESSAGE };
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not update the invoice status.',
    };
  }
}
