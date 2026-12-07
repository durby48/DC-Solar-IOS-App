/**
 * The artwork queue (2026-12-07) — what is being drawn, what failed and WHY.
 *
 * Server side: `art_queue` rows are drawn by the `art-worker` edge function
 * (cron every minute, or kicked at once). Every attempt — from the worker, the
 * job screen or the card screen — writes one `art_attempts` row with a
 * plain-English cause. Both tables are admin-read under RLS; a crew member
 * reads nothing, which this file reports as an empty queue.
 *
 * Actions (retry, queue everything) go through `art-worker`, which re-checks
 * that the caller is an admin.
 */

import { ART_INVOKE_TIMEOUT_MS, describeInvokeError } from '@/lib/artwork';
import { supabase } from '@/lib/supabase';

export type ArtKind = 'property' | 'card';
export type QueueStatus = 'queued' | 'running' | 'done' | 'failed';

export interface ArtQueueRow {
  id: number;
  kind: ArtKind;
  target: string;
  jobId: string | null;
  status: QueueStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastStage: string | null;
  lastCause: string | null;
  permanent: boolean;
  batch: string | null;
  updatedAt: string;
}

export interface ArtAttempt {
  id: number;
  createdAt: string;
  kind: string;
  target: string;
  via: string | null;
  stage: string;
  ok: boolean;
  httpStatus: number | null;
  finishReason: string | null;
  blockReason: string | null;
  cause: string;
  attempts: number | null;
  durationMs: number | null;
}

export interface QueueSummary {
  total: number;
  done: number;
  failed: number;
  queued: number;
  running: number;
}

function toRow(r: Record<string, unknown>): ArtQueueRow {
  return {
    id: Number(r.id),
    kind: r.kind as ArtKind,
    target: String(r.target),
    jobId: (r.job_id as string | null) ?? null,
    status: r.status as QueueStatus,
    attempts: Number(r.attempts ?? 0),
    maxAttempts: Number(r.max_attempts ?? 3),
    nextAttemptAt: (r.next_attempt_at as string | null) ?? null,
    lastStage: (r.last_stage as string | null) ?? null,
    lastCause: (r.last_cause as string | null) ?? null,
    permanent: Boolean(r.permanent),
    batch: (r.batch as string | null) ?? null,
    updatedAt: String(r.updated_at ?? ''),
  };
}

export async function fetchArtQueue(limit = 400): Promise<{ ok: true; rows: ArtQueueRow[] } | { ok: false; message: string }> {
  try {
    const { data, error } = await supabase
      .from('art_queue')
      .select('id, kind, target, job_id, status, attempts, max_attempts, next_attempt_at, last_stage, last_cause, permanent, batch, updated_at')
      .order('id', { ascending: false })
      .limit(limit);
    if (error) return { ok: false, message: error.message };
    return { ok: true, rows: ((data ?? []) as Record<string, unknown>[]).map(toRow) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not read the art queue.' };
  }
}

/**
 * Progress for one batch (or everything): the newest row per target wins, so
 * a retried item counts once.
 */
export function summarize(rows: ArtQueueRow[], kind?: ArtKind, batch?: string | null): QueueSummary {
  const latest = new Map<string, ArtQueueRow>();
  for (const r of rows) {
    if (kind && r.kind !== kind) continue;
    if (batch && r.batch !== batch) continue;
    const key = `${r.kind}:${r.target}`;
    const seen = latest.get(key);
    if (!seen || r.id > seen.id) latest.set(key, r);
  }
  const s: QueueSummary = { total: 0, done: 0, failed: 0, queued: 0, running: 0 };
  for (const r of latest.values()) {
    s.total++;
    s[r.status]++;
  }
  return s;
}

export async function fetchArtAttempts(
  filter: { kind?: string; target?: string; failedOnly?: boolean; limit?: number } = {},
): Promise<ArtAttempt[]> {
  try {
    let q = supabase
      .from('art_attempts')
      .select('id, created_at, kind, target, via, stage, ok, http_status, finish_reason, block_reason, cause, attempts, duration_ms')
      .order('id', { ascending: false })
      .limit(filter.limit ?? 50);
    if (filter.kind) q = q.eq('kind', filter.kind);
    if (filter.target) q = q.eq('target', filter.target);
    if (filter.failedOnly) q = q.eq('ok', false);
    const { data, error } = await q;
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((r) => ({
      id: Number(r.id),
      createdAt: String(r.created_at),
      kind: String(r.kind),
      target: String(r.target),
      via: (r.via as string | null) ?? null,
      stage: String(r.stage),
      ok: Boolean(r.ok),
      httpStatus: (r.http_status as number | null) ?? null,
      finishReason: (r.finish_reason as string | null) ?? null,
      blockReason: (r.block_reason as string | null) ?? null,
      cause: String(r.cause),
      attempts: (r.attempts as number | null) ?? null,
      durationMs: (r.duration_ms as number | null) ?? null,
    }));
  } catch {
    return [];
  }
}

type ActionResult = { ok: true; count: number } | { ok: false; message: string };

async function workerAction(body: Record<string, unknown>, countKey: string): Promise<ActionResult> {
  try {
    const { data, error } = await supabase.functions.invoke('art-worker', {
      body,
      timeout: ART_INVOKE_TIMEOUT_MS,
    });
    if (error) return { ok: false, message: await describeInvokeError(error, 'The art worker did not answer.') };
    const result = data as Record<string, unknown> | null;
    if (!result?.ok) return { ok: false, message: String(result?.error ?? 'The art worker refused.') };
    return { ok: true, count: Number(result[countKey] ?? 0) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'The art worker did not answer.' };
  }
}

/** Put failed rows back in the queue (attempts reset) and start a run. */
export function retryArt(ids: number[]): Promise<ActionResult> {
  return workerAction({ action: 'retry', ids }, 'requeued');
}

export function retryAllFailedArt(): Promise<ActionResult> {
  return workerAction({ action: 'retry_failed' }, 'requeued');
}

/** Queue a redraw of every job's house picture and/or every job card. Costs ~4¢ per picture. */
export function queueAllArt(kinds: ArtKind[]): Promise<ActionResult> {
  return workerAction({ action: 'enqueue_all', kinds }, 'queued');
}

/** Start a worker run now instead of waiting for the next minute. */
export function runArtWorker(): Promise<ActionResult> {
  return workerAction({ action: 'run' }, 'accepted');
}

export interface RefreshCardsResult {
  ok: true;
  updated: number;
  unchanged: number;
  skipped: number;
  artQueued: number;
  jobsWithoutCard: number;
}

/**
 * card-forge `refresh_cards`: recompute every job card's stats from the job
 * record as it is NOW and update the card in place (version + 1, snapshot kept
 * in card_history). Forged cards get fresh words; printed cards keep theirs.
 * `queueArt` also queues a redraw of each card's art (~4¢ each).
 */
export async function refreshJobCards(options: { queueArt?: boolean } = {}): Promise<RefreshCardsResult | { ok: false; message: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('card-forge', {
      body: { action: 'refresh_cards', queueArt: options.queueArt === true, rewriteText: 'auto' },
      timeout: 150_000,
    });
    if (error) return { ok: false, message: await describeInvokeError(error, 'The card refresh did not run.') };
    const result = data as { ok?: boolean; error?: string; counts?: Record<string, number> } | null;
    if (!result?.ok) return { ok: false, message: result?.error ?? 'The card refresh did not run.' };
    const c = result.counts ?? {};
    return {
      ok: true,
      updated: c.updated ?? 0,
      unchanged: c.unchanged ?? 0,
      skipped: c.skipped ?? 0,
      artQueued: c.artQueued ?? 0,
      jobsWithoutCard: c.jobsWithoutCard ?? 0,
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'The card refresh did not run.' };
  }
}
