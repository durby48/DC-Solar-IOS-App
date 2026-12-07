/**
 * Automatic app → QuickBooks sync (2026-12-07) — the app side of the `qbo-sync`
 * edge function. The database triggers keep QuickBooks current on their own;
 * this is only for an admin to SEE what synced and to retry by hand.
 */

import { readFunctionError } from '@/lib/artwork';
import { supabase } from '@/lib/supabase';

export type QboSyncJob = {
  jobId: string;
  jobNumber: string | null;
  name: string | null;
  /** linked = in QuickBooks and up to date; pending = waiting for the next sync; error = see message. */
  state: 'linked' | 'pending' | 'error';
  linked: boolean;
  message: string | null;
  at: string | null;
};

export type QboSyncLogRow = {
  kind: string;
  app_id: string | null;
  job_id: string | null;
  ok: boolean;
  action: string;
  message: string | null;
  created_at: string;
};

export type QboSyncStatus = {
  counts: { linked: number; pending: number; error: number };
  jobs: QboSyncJob[];
  recent: QboSyncLogRow[];
};

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

async function call<T>(body: Record<string, unknown>): Promise<Result<T>> {
  const { data, error } = await supabase.functions.invoke('qbo-sync', { body });
  if (error) return { ok: false, message: (await readFunctionError(error)) ?? 'Could not reach QuickBooks.' };
  const res = data as { ok?: boolean; error?: string } & T;
  if (!res?.ok) return { ok: false, message: res?.error ?? 'QuickBooks sync failed.' };
  return { ok: true, value: res };
}

export const fetchQboSyncStatus = () => call<QboSyncStatus>({ action: 'status' });

/** Sync one job now: its sub-customer, estimates and (once billed) its invoice. */
export const syncJobNow = (jobId: string) => call<Record<string, unknown>>({ action: 'job', jobId });

/** Sync everything that is missing or changed (the same as the hourly sweep). */
export const syncAllNow = () => call<Record<string, unknown>>({ action: 'sweep', full: true });
