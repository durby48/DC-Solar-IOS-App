/**
 * art-worker — drains public.art_queue (2026-12-07).
 *
 * Who calls it:
 *   - cron: every minute `art_tick()` inserts an art_ticks row when there is
 *     work; its trigger is the existing notify_webhook(), and `notify`
 *     forwards here with header x-notify-secret: <NOTIFY_SECRET>. No new copy
 *     of any secret exists.
 *   - property-art / card-art { queue: true } "kick" it the same way so a
 *     press on the job screen starts at once.
 *   - an admin from the app (user JWT): { action: 'status' | 'retry' |
 *     'retry_failed' | 'enqueue_all' | 'run' }.
 *
 * verify_jwt is OFF (notify calls without a JWT): every request is checked
 * here — the notify secret, or a user JWT that belongs to an admin.
 *
 * A run answers 202 at once and works in the background (EdgeRuntime.waitUntil),
 * claiming ONE row at a time with art_claim() (FOR UPDATE SKIP LOCKED) and
 * taking another only while ≥ 75 s of its ~125 s budget remain. Several
 * concurrent runs never draw the same row.
 *
 * Outcome per row:
 *   ok                            → done
 *   permanent (safety block, ZERO_RESULTS with no job photo, bad key, ...)
 *                                 → failed, permanent = true
 *   transient (429, 5xx, timeout) → queued again with exponential backoff
 *                                   (1, 4, 16 min, or Google's retryDelay),
 *                                   failed after max_attempts
 * The cause of every attempt is in art_attempts; the latest is on the row.
 *
 * Cost guard: no new Gemini image call once ART_DAILY_CAP (default 200) billed
 * image calls were made in the last 24 h; rows wait with that cause instead.
 */

import {
  adminClient,
  authorizeCaller,
  CORS_HEADERS,
  jsonResponse,
  recordAttempt,
  runCardArt,
  runPropertyArt,
  type Admin,
  type ArtResult,
} from '../_shared/art-jobs.ts';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

const RUN_BUDGET_MS = 125_000;
const MIN_LEFT_TO_CLAIM_MS = 75_000;

interface QueueRow {
  id: number;
  company: string;
  kind: 'property' | 'card';
  target: string;
  job_id: string | null;
  force: boolean;
  photo_path: string | null;
  attempts: number;
  max_attempts: number;
  batch: string | null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ ok: false, error: 'POST only' }, 405);
  const admin = adminClient();

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const action = typeof body.action === 'string' ? body.action : 'run';

  const secret = Deno.env.get('NOTIFY_SECRET');
  const viaSecret = Boolean(secret) && req.headers.get('x-notify-secret') === secret;
  let who = 'cron';
  if (!viaSecret) {
    const caller = await authorizeCaller(req, admin, false);
    if (!caller.ok) return jsonResponse({ ok: false, code: caller.code, error: caller.cause }, caller.status);
    who = caller.who;
  }

  if (action === 'status') return jsonResponse(await status(admin, typeof body.batch === 'string' ? body.batch : null));

  if (action === 'retry' || action === 'retry_failed') {
    const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).filter((x) => typeof x === 'number') as number[] : [];
    if (action === 'retry' && ids.length === 0) return jsonResponse({ ok: false, error: 'ids is required.' }, 400);
    // 2026-12-07: a target can have several failed rows, and art_queue_active_key allows
    // only ONE queued/running row per (kind, target). Requeue just the newest failed row
    // per target, and skip targets that are already queued/running — otherwise the whole
    // update failed with a duplicate-key error.
    let failedQ = admin.from('art_queue').select('id, kind, target').eq('status', 'failed').order('id', { ascending: false });
    if (action === 'retry') failedQ = failedQ.in('id', ids);
    const [{ data: failed, error: fErr }, { data: active, error: aErr }] = await Promise.all([
      failedQ,
      admin.from('art_queue').select('kind, target').in('status', ['queued', 'running']),
    ]);
    if (fErr || aErr) return jsonResponse({ ok: false, error: (fErr ?? aErr)!.message }, 500);
    const busy = new Set(((active ?? []) as { kind: string; target: string }[]).map((r) => `${r.kind}:${r.target}`));
    const pick: number[] = [];
    for (const r of (failed ?? []) as { id: number; kind: string; target: string }[]) {
      const k = `${r.kind}:${r.target}`;
      if (busy.has(k)) continue;
      busy.add(k);
      pick.push(r.id);
    }
    if (pick.length === 0) return jsonResponse({ ok: true, requeued: 0 });
    const { data, error } = await admin
      .from('art_queue')
      .update({ status: 'queued', attempts: 0, permanent: false, next_attempt_at: new Date().toISOString(), finished_at: null, updated_at: new Date().toISOString() })
      .in('id', pick)
      .select('id');
    if (error) return jsonResponse({ ok: false, error: error.message }, 500);
    startRun(admin, `retry:${who}`);
    return jsonResponse({ ok: true, requeued: (data ?? []).length });
  }

  if (action === 'enqueue_all') {
    const kinds = Array.isArray(body.kinds) ? (body.kinds as string[]) : ['property'];
    const batch = typeof body.batch === 'string' ? body.batch : `all-${new Date().toISOString().slice(0, 10)}`;
    const n = await enqueueAll(admin, kinds, batch, who);
    startRun(admin, `enqueue:${who}`);
    return jsonResponse({ ok: true, queued: n, batch });
  }

  // run
  const runs = Math.max(1, Math.min(3, Number(body.parallel ?? 1) || 1));
  for (let i = 0; i < runs; i++) startRun(admin, `${who}#${i}`);
  return jsonResponse({ ok: true, accepted: true }, 202);
});

function startRun(admin: Admin, worker: string): void {
  const p = drain(admin, worker).catch((e) =>
    console.error(JSON.stringify({ evt: 'art_worker_crash', worker, message: e instanceof Error ? e.message : String(e) })),
  );
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
}

async function billedLast24h(admin: Admin): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data } = await admin.from('art_attempts').select('billed_calls').gte('created_at', since).gt('billed_calls', 0).limit(2000);
  return ((data ?? []) as { billed_calls: number }[]).reduce((s, r) => s + (r.billed_calls ?? 0), 0);
}

async function drain(admin: Admin, worker: string): Promise<void> {
  const started = Date.now();
  const deadline = started + RUN_BUDGET_MS;
  const cap = Number(Deno.env.get('ART_DAILY_CAP') ?? '200') || 200;
  let processed = 0;

  while (deadline - Date.now() >= MIN_LEFT_TO_CLAIM_MS) {
    const used = await billedLast24h(admin);
    if (used >= cap) {
      console.log(JSON.stringify({ evt: 'art_worker_cap', worker, used, cap }));
      await admin
        .from('art_queue')
        .update({ last_stage: 'budget', last_cause: `Daily Gemini image cap reached (${used}/${cap} billed calls in 24 h) — waiting; raise ART_DAILY_CAP to continue.`, updated_at: new Date().toISOString() })
        .eq('status', 'queued');
      break;
    }

    const { data, error } = await admin.rpc('art_claim', { p_worker: worker, p_limit: 1 });
    if (error) {
      console.error(JSON.stringify({ evt: 'art_claim_failed', worker, message: error.message }));
      break;
    }
    const rows = (data ?? []) as QueueRow[];
    if (rows.length === 0) break;
    const row = rows[0];
    processed++;

    let r: ArtResult;
    try {
      r = row.kind === 'property'
        ? await runPropertyArt(admin, { jobId: row.target, photoPath: row.photo_path, force: row.force, queueId: row.id, via: 'worker', caller: worker, deadline })
        : await runCardArt(admin, { cardId: row.target, force: row.force, queueId: row.id, via: 'worker', caller: worker, deadline });
    } catch (e) {
      const cause = `Worker crashed on this item: ${e instanceof Error ? e.message : String(e)}`;
      await recordAttempt(admin, { kind: row.kind, target: row.target, queue_id: row.id, via: 'worker', stage: 'db', ok: false, cause, caller: worker });
      r = { ok: false, status: 500, stage: 'db', cause, permanent: false, billed_calls: 0 };
    }
    await settle(admin, row, r);
  }
  console.log(JSON.stringify({ evt: 'art_worker_run', worker, processed, ms: Date.now() - started }));
}

async function settle(admin: Admin, row: QueueRow, r: ArtResult): Promise<void> {
  const now = new Date();
  // A run that ran out of wall clock before calling Gemini is not the item's fault.
  const outOfTime = !r.ok && r.stage === 'timeout' && /Not enough time left/.test(r.cause);
  if (r.ok) {
    await admin.from('art_queue').update({
      status: 'done', finished_at: now.toISOString(), last_stage: 'done', last_cause: r.cached ? 'Already up to date.' : r.cause,
      claimed_at: null, updated_at: now.toISOString(),
    }).eq('id', row.id);
    return;
  }
  const exhausted = row.attempts >= row.max_attempts && !outOfTime;
  if (r.permanent || exhausted) {
    await admin.from('art_queue').update({
      status: 'failed', permanent: r.permanent, finished_at: now.toISOString(), last_stage: r.stage,
      last_cause: r.permanent ? r.cause : `${r.cause} — gave up after ${row.attempts} tries.`,
      claimed_at: null, updated_at: now.toISOString(),
    }).eq('id', row.id);
    return;
  }
  const backoffMs = Math.max(r.retry_after_ms ?? 0, 60_000 * 4 ** Math.max(0, row.attempts - 1)) + Math.floor(Math.random() * 15_000);
  await admin.from('art_queue').update({
    status: 'queued', next_attempt_at: new Date(now.getTime() + (outOfTime ? 0 : backoffMs)).toISOString(),
    attempts: outOfTime ? Math.max(0, row.attempts - 1) : row.attempts,
    last_stage: r.stage, last_cause: r.cause, claimed_at: null, claimed_by: null, updated_at: now.toISOString(),
  }).eq('id', row.id);
}

async function enqueueAll(admin: Admin, kinds: string[], batch: string, who: string): Promise<number> {
  let n = 0;
  if (kinds.includes('property')) {
    const { data: jobs } = await admin.from('jobs').select('id').eq('company', 'dc-solar');
    for (const j of (jobs ?? []) as { id: string }[]) {
      const { error } = await admin.rpc('art_enqueue', { p_kind: 'property', p_target: j.id, p_job_id: j.id, p_force: true, p_batch: batch, p_by: who });
      if (!error) n++;
    }
  }
  if (kinds.includes('card')) {
    const { data: cards } = await admin.from('cards').select('id, job_id').eq('company', 'dc-solar').eq('card_type', 'job').is('archived_at', null);
    for (const c of (cards ?? []) as { id: string; job_id: string | null }[]) {
      const { error } = await admin.rpc('art_enqueue', { p_kind: 'card', p_target: c.id, p_job_id: c.job_id, p_force: true, p_batch: batch, p_by: who, p_priority: 6 });
      if (!error) n++;
    }
  }
  return n;
}

async function status(admin: Admin, batch: string | null) {
  let q = admin.from('art_queue').select('id, kind, target, status, attempts, last_stage, last_cause, permanent, batch, updated_at').order('id', { ascending: false }).limit(500);
  if (batch) q = q.eq('batch', batch);
  const { data } = await q;
  const rows = (data ?? []) as { status: string; kind: string }[];
  const counts: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    counts[r.kind] ??= {};
    counts[r.kind][r.status] = (counts[r.kind][r.status] ?? 0) + 1;
  }
  return { ok: true, counts, rows };
}
