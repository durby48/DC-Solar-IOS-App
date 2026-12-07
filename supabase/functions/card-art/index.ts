/**
 * card-art — (re)generate the artwork for one trading card with Gemini.
 *
 * The 61 cards in the original deck were drawn by `tools/generate_art.py` in
 * the dc-solar-tcg repo. The same prompt construction is reimplemented,
 * deliberately verbatim, in ../_shared/art-jobs.ts (runCardArt) so a card
 * generated in 2027 still looks like it belongs to the set, and so the queue
 * worker (art-worker) draws cards with exactly the same code as this endpoint.
 *
 * THE PROMPT IS THREE PARTS AND ALL THREE MATTER:
 *   STYLE preamble  — what makes every card look like the same product;
 *   the card's own `art_prompt` (+ a per-type framing note);
 *   the rarity burst — the energy treatment whose COLOUR encodes the rarity.
 *
 * HOUSE-ART CARDS. When the card is linked to a real job that has ready
 * property artwork, that cartoon is passed in as an inline image and the
 * prompt becomes "keep this house exactly, add the energy pass".
 *
 * 2026-12-07: Gemini call via ../_shared/gemini-image.ts (timeout, retries,
 * finishReason/blockReason), the new picture goes to a NEW file and the card's
 * art_path is swapped only on success, and every call writes one art_attempts
 * row with a plain-English cause.
 *
 * Auth: verify_jwt ON plus a server-side admin re-check (or the service role).
 * Every call costs real money (~4¢), so existing art is returned as-is unless
 * `force: true`.
 *
 * POST { cardId, force?, queue? } → { ok: true, artPath, cached?, version? }
 *   queue: true → art_queue + kick art-worker → { ok: true, queued: true }
 */

import {
  adminClient,
  authorizeCaller,
  CORS_HEADERS,
  jsonResponse,
  recordAttempt,
  runCardArt,
} from '../_shared/art-jobs.ts';

const CARD_ID_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ ok: false, code: 'method_not_allowed', error: 'POST only' }, 405);
  const started = Date.now();

  try {
    const admin = adminClient();
    let payload: { cardId?: string; force?: boolean; queue?: boolean };
    try {
      payload = (await req.json()) as typeof payload;
    } catch {
      return jsonResponse({ ok: false, code: 'bad_request', error: 'Invalid JSON body.' }, 400);
    }
    const cardId = payload.cardId?.trim().toLowerCase() ?? '';

    const caller = await authorizeCaller(req, admin, true);
    if (!caller.ok) {
      if (CARD_ID_RE.test(cardId)) {
        await recordAttempt(admin, { kind: 'card', target: cardId, via: 'card-art', stage: 'auth', ok: false, cause: caller.cause });
      }
      return jsonResponse({ ok: false, code: caller.code, error: caller.cause }, caller.status);
    }
    if (!CARD_ID_RE.test(cardId)) {
      return jsonResponse({ ok: false, code: 'bad_request', error: 'cardId is required and looks like "job-26019".' }, 400);
    }

    if (payload.queue) {
      const { data: card } = await admin.from('cards').select('job_id').eq('id', cardId).maybeSingle();
      const { data, error } = await admin.rpc('art_enqueue', {
        p_kind: 'card', p_target: cardId, p_job_id: (card as { job_id?: string | null } | null)?.job_id ?? null,
        p_force: payload.force !== false, p_batch: 'manual', p_by: caller.who, p_priority: 1,
      });
      if (error) return jsonResponse({ ok: false, code: 'server_error', error: `Could not queue the card art: ${error.message}` }, 500);
      const secret = Deno.env.get('NOTIFY_SECRET');
      if (secret) {
        await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/art-worker`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-notify-secret': secret },
          body: '{"action":"run","source":"kick"}',
          signal: AbortSignal.timeout(8_000),
        }).catch(() => undefined);
      }
      return jsonResponse({ ok: true, queued: true, queueId: data });
    }

    const r = await runCardArt(admin, {
      cardId,
      force: payload.force === true,
      via: 'card-art',
      caller: caller.who,
      deadline: started + 125_000,
    });
    if (r.ok) return jsonResponse({ ok: true, artPath: r.artPath, version: r.version, cached: Boolean(r.cached) });
    const code = r.stage === 'gemini' || r.stage === 'timeout' ? 'gemini_error' : r.stage === 'input' ? 'bad_request' : 'server_error';
    return jsonResponse({ ok: false, code: r.status === 503 ? 'not_configured' : code, error: r.cause, stage: r.stage, permanent: r.permanent }, r.status);
  } catch (e) {
    return jsonResponse({ ok: false, code: 'server_error', error: e instanceof Error ? e.message : 'Card art generation failed.' }, 500);
  }
});
