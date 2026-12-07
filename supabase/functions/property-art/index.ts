/**
 * property-art — turn a job's address into a cartoon picture of that property.
 *
 * Pipeline for one job (the work itself lives in ../_shared/art-jobs.ts so the
 * queue worker, art-worker, runs exactly the same code):
 *   1. Street View metadata (free; outdoor panoramas only) → Street View image.
 *      ZERO_RESULTS / NOT_FOUND / REQUEST_DENIED fall back to the job's own
 *      earliest photo when it has one.
 *   2. Gemini image-to-image "make this a clean cartoon" (../_shared/gemini-image.ts:
 *      timeout, retries with backoff, finishReason / blockReason read).
 *   3. The PNG goes to a NEW path in the private `property-art` bucket and
 *      job_artwork.art_path is swapped only on success — a failed regenerate
 *      never hides the old picture.
 *   4. Every call writes one art_attempts row with a plain-English cause.
 *
 * 2026-12-07: CORS added. Before this the function answered the browser's
 * OPTIONS preflight with 405 and no Access-Control-* headers, so every press
 * of "Generate" on the web app failed in the browser before the function ran.
 *
 * POST { jobId, photoPath?, force?, queue? }
 *   queue: true  → put it on art_queue, kick art-worker, answer at once
 *                  { ok, queued: true, queueId } (the app polls job_artwork).
 *   otherwise    → draw now (≤ ~2 min) → { ok, artPath, cached? } or
 *                  { ok:false, error, code, stage, cause }.
 *
 * Auth: verify_jwt ON + a server-side admin re-check (owner/operator/developer),
 * or the service role.
 *
 * Secrets: GOOGLE_API_KEY (Maps, Street View Static) and GEMINI_API_KEY (AI
 * Studio). They must be two keys: Google will not authorise one key for both
 * Maps and generativelanguage.googleapis.com (verified 2026-08-04).
 * Optional: GEMINI_IMAGE_MODEL (default gemini-3.1-flash-image).
 */

import {
  adminClient,
  authorizeCaller,
  CORS_HEADERS,
  jsonResponse,
  recordAttempt,
  runPropertyArt,
} from '../_shared/art-jobs.ts';

interface Payload {
  jobId?: string;
  photoPath?: string;
  force?: boolean;
  queue?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ ok: false, code: 'method_not_allowed', error: 'POST only' }, 405);
  const started = Date.now();
  const admin = adminClient();

  let payload: Payload;
  try {
    payload = (await req.json()) as Payload;
  } catch {
    return jsonResponse({ ok: false, code: 'bad_request', error: 'Invalid JSON body.' }, 400);
  }
  const jobId = payload.jobId?.trim() ?? '';

  const caller = await authorizeCaller(req, admin, true);
  if (!caller.ok) {
    if (UUID_RE.test(jobId)) {
      await recordAttempt(admin, { kind: 'property', target: jobId, via: 'property-art', stage: 'auth', ok: false, cause: caller.cause });
    }
    return jsonResponse({ ok: false, code: caller.code, error: caller.cause, stage: 'auth' }, caller.status);
  }
  if (!UUID_RE.test(jobId)) return jsonResponse({ ok: false, code: 'bad_request', error: 'jobId is required.' }, 400);

  if (payload.queue) {
    const { data, error } = await admin.rpc('art_enqueue', {
      p_kind: 'property', p_target: jobId, p_job_id: jobId, p_force: payload.force !== false,
      p_photo_path: payload.photoPath ?? null, p_batch: 'manual', p_by: caller.who, p_priority: 1,
    });
    if (error) {
      await recordAttempt(admin, { kind: 'property', target: jobId, via: 'property-art', stage: 'db', ok: false, cause: `Could not queue: ${error.message}`, caller: caller.who });
      return jsonResponse({ ok: false, code: 'server_error', error: `Could not queue the artwork: ${error.message}` }, 500);
    }
    await kickWorker();
    return jsonResponse({ ok: true, queued: true, queueId: data });
  }

  const r = await runPropertyArt(admin, {
    jobId,
    photoPath: payload.photoPath ?? null,
    force: payload.force === true,
    via: 'property-art',
    caller: caller.who,
    deadline: started + 125_000,
  });
  if (r.ok) return jsonResponse({ ok: true, artPath: r.artPath, cached: Boolean(r.cached), source: r.source });
  return jsonResponse({ ok: false, code: r.stage, stage: r.stage, error: r.cause, cause: r.cause, permanent: r.permanent }, r.status);
});

/** Start a worker run now instead of waiting for the next cron minute. */
async function kickWorker(): Promise<void> {
  const secret = Deno.env.get('NOTIFY_SECRET');
  const url = Deno.env.get('SUPABASE_URL');
  if (!secret || !url) return;
  try {
    await fetch(`${url}/functions/v1/art-worker`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-notify-secret': secret },
      body: JSON.stringify({ action: 'run', source: 'kick' }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    // the cron tick picks it up within a minute
  }
}
