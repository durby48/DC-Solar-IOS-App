/**
 * Per-job property artwork (2026-08-04 overhaul).
 *
 * Every job gets one cartoon illustration of its ACTUAL property: Street View
 * fetches the house from `jobs.address`, the `property-art` edge function
 * cartoonifies it with Gemini, and the result is cached in the private
 * `property-art` bucket. Cards fall back to the drawn illustration in
 * components/PropertyArt.tsx whenever a job has no artwork yet.
 *
 * Never throws — every screen that uses artwork must degrade to the fallback
 * rather than break the pipeline.
 */

import { supabase } from '@/lib/supabase';

const ART_BUCKET = 'property-art';
/** Signed URLs live an hour; the pipeline refetches on focus anyway. */
const SIGNED_URL_TTL = 3600;

export type ArtworkStatus = 'pending' | 'ready' | 'failed';

export interface JobArtwork {
  jobId: string;
  status: ArtworkStatus;
  source: 'streetview' | 'photo';
  artPath: string | null;
  sourceRef: string | null;
  error: string | null;
  /** Set while a (re)draw is running; the old picture stays visible meanwhile. */
  workingSince: string | null;
  /** The exact cause of the LAST attempt ('ok' after a success). */
  lastCause: string | null;
  /** street_view | photo | gemini | storage | timeout | done … */
  lastStage: string | null;
  lastAttemptAt: string | null;
}

/** A row the old function (or a killed worker) left 'working' for 10+ minutes is dead. */
const STALE_WORKING_MS = 10 * 60_000;

export function isArtworkWorking(row: JobArtwork | null | undefined): boolean {
  if (!row) return false;
  const since = row.workingSince ?? (row.status === 'pending' ? row.lastAttemptAt : null);
  if (!since) return false;
  return Date.now() - new Date(since).getTime() < STALE_WORKING_MS;
}

/**
 * Artwork rows for every job, keyed by job id. Empty map when the table is
 * missing (migration not applied) or unreadable — callers then draw the
 * fallback illustration, which is the same thing they'd do for a job with no
 * artwork.
 */
export async function fetchJobArtwork(): Promise<Map<string, JobArtwork>> {
  const map = new Map<string, JobArtwork>();
  try {
    let { data, error } = await supabase
      .from('job_artwork')
      .select('job_id, status, source, art_path, source_ref, error, working_since, last_cause, last_stage, last_attempt_at');
    if (error) {
      // Columns from 2026-12-07_art_queue.sql missing — read the original shape.
      ({ data, error } = await supabase
        .from('job_artwork')
        .select('job_id, status, source, art_path, source_ref, error'));
    }
    if (error || !data) return map;
    for (const row of data as Record<string, unknown>[]) {
      const jobId = row.job_id as string;
      map.set(jobId, {
        jobId,
        status: (row.status as ArtworkStatus) ?? 'pending',
        source: (row.source as 'streetview' | 'photo') ?? 'streetview',
        artPath: (row.art_path as string | null) ?? null,
        sourceRef: (row.source_ref as string | null) ?? null,
        error: (row.error as string | null) ?? null,
        workingSince: (row.working_since as string | null) ?? null,
        lastCause: (row.last_cause as string | null) ?? null,
        lastStage: (row.last_stage as string | null) ?? null,
        lastAttemptAt: (row.last_attempt_at as string | null) ?? null,
      });
    }
  } catch {
    // fall through to the empty map
  }
  return map;
}

/**
 * Signed display URLs for every job that has ready artwork, keyed by job id.
 * One batched request for the whole pipeline rather than one per card.
 */
export async function fetchArtworkUrls(
  artwork?: Map<string, JobArtwork>,
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  try {
    const rows = artwork ?? (await fetchJobArtwork());
    // Any row WITH a picture shows it — a failed or running redraw never hides
    // the previous good art (2026-12-07).
    const ready = [...rows.values()].filter(
      (a): a is JobArtwork & { artPath: string } =>
        typeof a.artPath === 'string' && a.artPath.length > 0,
    );
    if (ready.length === 0) return urls;

    const { data, error } = await supabase.storage
      .from(ART_BUCKET)
      .createSignedUrls(ready.map((a) => a.artPath), SIGNED_URL_TTL);
    if (error || !data) return urls;

    data.forEach((entry, index) => {
      const signed = (entry as { signedUrl?: string | null }).signedUrl;
      const job = ready[index];
      if (signed && job) urls.set(job.jobId, signed);
    });
  } catch {
    // fall through to whatever we managed to sign
  }
  return urls;
}

/**
 * Pull the real message out of a failed functions.invoke().
 *
 * supabase-js collapses every non-2xx response into the useless string
 * "Edge Function returned a non-2xx status code" and hides the actual body on
 * `error.context` (a Response). Without this, a missing API key, a Street View
 * coverage miss and a Gemini rejection all look identical to the user.
 *
 * Bodies come in several shapes: our functions send `{ error }` (sometimes with
 * `cause`), the Supabase gateway sends `{ code, message }` (e.g.
 * UNAUTHORIZED_NO_AUTH_HEADER), others `{ msg }`. Status 546 (the function hit
 * its CPU/memory/wall-clock limit and was killed) and 504 (gateway timeout)
 * usually arrive with no useful body, so they get their own sentence.
 * A request that never reached the server (offline, CORS, our own timeout) has
 * no Response at all — `describeInvokeError` covers that.
 */
export async function readFunctionError(error: unknown): Promise<string | null> {
  const context = (error as { context?: unknown })?.context;
  if (!context || typeof context !== 'object') return null;
  const response = context as Response;
  if (typeof response.clone !== 'function') return null;
  const status = typeof response.status === 'number' ? response.status : null;
  const limitNote =
    status === 546
      ? 'The server stopped the job because it ran out of time or memory (546 WORKER_LIMIT).'
      : status === 504
        ? 'The server took too long to answer (504 gateway timeout).'
        : null;
  try {
    const body = (await response.clone().json()) as Record<string, unknown>;
    const pick = (key: string): string | null => {
      const value = body?.[key];
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    };
    const message =
      pick('error') ?? pick('message') ?? pick('msg') ?? pick('error_description') ?? pick('cause');
    const code = pick('code');
    if (message) {
      const withCode =
        code && /^[A-Z0-9_]+$/.test(code) && !message.includes(code) ? `${message} (${code})` : message;
      return limitNote ? `${limitNote} ${withCode}` : withCode;
    }
    if (code) return limitNote ? `${limitNote} (${code})` : `The server answered ${status ?? ''} ${code}.`;
  } catch {
    // not JSON — fall through to text
  }
  try {
    const text = (await response.clone().text()).trim();
    if (text.length > 0 && !/^<!doctype|^<html/i.test(text)) {
      return limitNote ? `${limitNote} ${text.slice(0, 200)}` : text.slice(0, 300);
    }
  } catch {
    // give up; caller falls back to the generic message
  }
  if (limitNote) return limitNote;
  return status ? `The server answered HTTP ${status} with no explanation.` : null;
}

/** Any invoke failure as one sentence: server body first, then the transport error. */
export async function describeInvokeError(error: unknown, fallback: string): Promise<string> {
  const detail = await readFunctionError(error);
  if (detail) return detail;
  const name = (error as { name?: string })?.name ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (name === 'FunctionsFetchError' || /Failed to send a request/i.test(message)) {
    const inner = (error as { context?: { message?: string; name?: string } })?.context;
    if (
      inner?.name === 'AbortError' ||
      inner?.name === 'TimeoutError' ||
      /abort|timed? ?out/i.test(inner?.message ?? '')
    ) {
      return 'No answer from the server in time (the request timed out on this device). It may still finish — check again in a minute.';
    }
    return `Could not reach the server (${inner?.message ?? 'network error'}). Check the connection and try again.`;
  }
  return message || fallback;
}

/** How long the app waits for an artwork call before giving up on the answer. */
export const ART_INVOKE_TIMEOUT_MS = 30_000;

export type GenerateResult =
  | { ok: true; cached: boolean; queued?: boolean }
  | { ok: false; message: string };

/**
 * Ask for one job's artwork to be (re)drawn. Admin-only server-side.
 * `photoPath` overrides Street View with a photo already in storage; `force`
 * regenerates even when ready artwork exists.
 *
 * Since 2026-12-07 this QUEUES the work (art_queue → art-worker) and returns
 * at once; the caller polls `fetchJobArtwork()` (workingSince / lastCause).
 * The old synchronous call could run past the function's wall clock and the
 * app had no timeout at all.
 */
export async function generateArtwork(
  jobId: string,
  options: { photoPath?: string; force?: boolean } = {},
): Promise<GenerateResult> {
  try {
    const { data, error } = await supabase.functions.invoke('property-art', {
      body: { jobId, ...options, queue: true },
      timeout: ART_INVOKE_TIMEOUT_MS,
    });
    if (error) {
      return { ok: false, message: await describeInvokeError(error, 'Artwork generation failed.') };
    }
    const result = data as { ok?: boolean; cached?: boolean; queued?: boolean; error?: string } | null;
    if (!result?.ok) {
      return { ok: false, message: result?.error ?? 'Artwork generation failed.' };
    }
    return { ok: true, cached: Boolean(result.cached), queued: Boolean(result.queued) };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Artwork generation failed.',
    };
  }
}

/** Signed URL for a single job's artwork, or null. */
export async function fetchArtworkUrl(jobId: string): Promise<string | null> {
  const rows = await fetchJobArtwork();
  const row = rows.get(jobId);
  if (!row || !row.artPath) return null;
  try {
    const { data, error } = await supabase.storage
      .from(ART_BUCKET)
      .createSignedUrl(row.artPath, SIGNED_URL_TTL);
    if (error || !data?.signedUrl) return null;
    return data.signedUrl;
  } catch {
    return null;
  }
}
