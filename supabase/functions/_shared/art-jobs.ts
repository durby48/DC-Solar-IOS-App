/**
 * The two artwork jobs — a job's house cartoon and a trading card's art — as
 * plain functions, shared by the synchronous endpoints (property-art,
 * card-art) and the queue worker (art-worker). 2026-12-07.
 *
 * Every call ends in exactly ONE art_attempts row with a plain-English cause
 * (and one JSON console line), success or failure. That is the owner's rule:
 * "I want to know exactly what the cause is in the future."
 *
 * Old art is never hidden: the new picture goes to a NEW storage path and
 * art_path is swapped only after the upload succeeds. While a redraw runs,
 * job_artwork.working_since is set and status stays whatever it was.
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { generateImage, toBase64, type ImageOutcome } from './gemini-image.ts';

// deno-lint-ignore no-explicit-any
export type Admin = ReturnType<typeof createClient<any>>;

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}

export function adminClient(): Admin {
  return createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
}

/** The role claim of a JWT. Only trustworthy where the gateway verified it (verify_jwt ON). */
export function jwtRole(jwt: string): string | null {
  try {
    const payload = jwt.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { role?: string }).role ?? null;
  } catch {
    return null;
  }
}

/**
 * A new-style `sb_secret_…` key (not a JWT, so its role cannot be read). It is
 * proven by USING it: only a secret key may list auth users. A wrong key fails.
 */
export async function isSecretKey(token: string): Promise<boolean> {
  if (!token.startsWith('sb_secret_')) return false;
  try {
    const probe = createClient(Deno.env.get('SUPABASE_URL')!, token, { auth: { persistSession: false, autoRefreshToken: false } });
    const { error } = await probe.auth.admin.listUsers({ page: 1, perPage: 1 });
    return !error;
  } catch {
    return false;
  }
}

export type Caller =
  | { ok: true; who: string; service: boolean }
  | { ok: false; status: number; code: string; cause: string };

/**
 * Admin (owner/operator/developer) by user JWT, or the service role when the
 * gateway verified the JWT (`trustRoleClaim`, i.e. verify_jwt ON).
 */
export async function authorizeCaller(req: Request, admin: Admin, trustRoleClaim: boolean): Promise<Caller> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return { ok: false, status: 401, code: 'unauthorized', cause: 'No Authorization header — the caller is not signed in.' };
  if (trustRoleClaim && jwtRole(jwt) === 'service_role') return { ok: true, who: 'service role', service: true };
  if (await isSecretKey(jwt)) return { ok: true, who: 'service role (secret key)', service: true };
  const { data, error } = await admin.auth.getUser(jwt);
  const email = data?.user?.email?.toLowerCase();
  if (error || !email) {
    return { ok: false, status: 401, code: 'unauthorized', cause: `Sign-in token rejected (${error?.message ?? 'no user'}). Sign in again.` };
  }
  const { data: rows, error: empErr } = await admin
    .from('employees')
    .select('is_developer, role')
    .eq('email', email)
    .limit(5);
  if (empErr) return { ok: false, status: 500, code: 'server_error', cause: `Could not read the employee record: ${empErr.message}` };
  const list = (rows ?? []) as { is_developer?: boolean; role?: string }[];
  const isAdmin = list.some((e) => e.is_developer || e.role === 'owner' || e.role === 'operator');
  if (!isAdmin) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      cause: `${email} is not an admin (owner, operator or developer) — only admins can make artwork.`,
    };
  }
  return { ok: true, who: email, service: false };
}

export interface AttemptRecord {
  kind: 'property' | 'card' | 'marketing';
  target: string;
  queue_id?: number | null;
  via: string;
  stage: string;
  ok: boolean;
  cause: string;
  gemini?: ImageOutcome | null;
  source?: string | null;
  caller?: string | null;
  duration_ms?: number;
  company?: string;
}

/** One art_attempts row + one JSON log line. Never throws. */
export async function recordAttempt(admin: Admin, a: AttemptRecord): Promise<void> {
  const row = {
    company: a.company ?? 'dc-solar',
    kind: a.kind,
    target: a.target,
    queue_id: a.queue_id ?? null,
    via: a.via,
    stage: a.stage,
    ok: a.ok,
    cause: a.cause.slice(0, 1000),
    http_status: a.gemini?.http_status ?? null,
    finish_reason: a.gemini?.finish_reason ?? null,
    block_reason: a.gemini?.block_reason ?? null,
    attempts: a.gemini?.attempts ?? null,
    billed_calls: a.gemini?.billed_calls ?? 0,
    duration_ms: a.duration_ms ?? a.gemini?.ms ?? null,
    model: a.gemini?.model ?? null,
    source: a.source ?? null,
    caller: a.caller ?? null,
  };
  console.log(JSON.stringify({ evt: 'art_attempt', ...row }));
  try {
    const { error } = await admin.from('art_attempts').insert(row);
    if (error) console.error(JSON.stringify({ evt: 'art_attempt_insert_failed', message: error.message }));
  } catch (e) {
    console.error(JSON.stringify({ evt: 'art_attempt_insert_failed', message: String(e) }));
  }
}

export interface ArtResult {
  ok: boolean;
  /** HTTP status a synchronous endpoint should answer with. */
  status: number;
  stage: string;
  cause: string;
  /** Retrying cannot help (safety block, no coverage and no photo, bad key...). */
  permanent: boolean;
  retry_after_ms?: number | null;
  artPath?: string;
  cached?: boolean;
  version?: number;
  source?: string;
  billed_calls: number;
}

// ===========================================================================
// Property art — a job's house as a cartoon
// ===========================================================================

const PROPERTY_ASPECT = '16:9';
const STREETVIEW_SIZE = '640x400';

const CARTOON_PROMPT = [
  'Redraw this house as a clean, friendly 2D cartoon illustration.',
  'Flat vector style with bold simple shapes, soft pastel colors, smooth',
  'outlines, a clear blue sky, green lawn and simple stylized trees.',
  'Keep the building recognizable and accurate: SAME number of storeys, same',
  'rooflines, same siding/brick material and colour, same garage and window',
  'placement. Do not add extra floors or wings that are not in the photo.',
  'Frame the whole house across the middle of the image, foliage must not',
  'hide it.',
  'No people, no cars, no text, no watermarks, no house numbers.',
].join(' ');

interface StreetViewResult {
  ok: boolean;
  bytes?: Uint8Array;
  status?: string;
  cause: string;
  permanent: boolean;
}

/** Street View metadata (free) then the image, outdoor panoramas only. */
async function streetView(address: string, key: string): Promise<StreetViewResult> {
  const loc = encodeURIComponent(address);
  let meta: { status?: string; error_message?: string };
  try {
    const res = await fetch(
      `https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}&source=outdoor&key=${key}`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) {
      return {
        ok: false,
        cause: `Street View metadata request failed (HTTP ${res.status}) — Google's side or the key; will retry.`,
        permanent: res.status === 403,
      };
    }
    meta = await res.json();
  } catch (e) {
    return { ok: false, cause: `Could not reach Street View (${e instanceof Error ? e.message : String(e)}).`, permanent: false };
  }
  const status = meta.status ?? 'UNKNOWN';
  const detail = meta.error_message ? ` Google said: ${meta.error_message.slice(0, 160)}` : '';
  switch (status) {
    case 'OK':
      break;
    case 'ZERO_RESULTS':
      return { ok: false, status, permanent: true, cause: 'Street View has no outdoor photo at this address (ZERO_RESULTS). Add a photo of the house to the job and use "Use a photo".' };
    case 'NOT_FOUND':
      return { ok: false, status, permanent: true, cause: `Google could not find this address at all (NOT_FOUND) — check the job's address for typos.${detail}` };
    case 'OVER_QUERY_LIMIT':
      return { ok: false, status, permanent: false, cause: `Street View quota exceeded (OVER_QUERY_LIMIT) — the Maps key hit its daily/minute limit; will retry later.${detail}` };
    case 'REQUEST_DENIED':
      return { ok: false, status, permanent: true, cause: `Street View refused the key (REQUEST_DENIED) — GOOGLE_API_KEY is missing the Street View Static API or billing is off.${detail}` };
    case 'INVALID_REQUEST':
      return { ok: false, status, permanent: true, cause: `Street View rejected the request (INVALID_REQUEST) — the address is empty or malformed.${detail}` };
    default:
      return { ok: false, status, permanent: false, cause: `Street View metadata returned ${status}.${detail}` };
  }
  try {
    const img = await fetch(
      `https://maps.googleapis.com/maps/api/streetview?size=${STREETVIEW_SIZE}&location=${loc}` +
        `&source=outdoor&fov=80&pitch=8&return_error_code=true&key=${key}`,
      { signal: AbortSignal.timeout(20_000) },
    );
    if (!img.ok) {
      return { ok: false, status: 'IMAGE_HTTP', permanent: img.status === 404, cause: `Street View image request failed (HTTP ${img.status}).` };
    }
    const bytes = new Uint8Array(await img.arrayBuffer());
    if (bytes.length < 2_000) return { ok: false, permanent: false, cause: `Street View returned a ${bytes.length}-byte image (blank); will retry.` };
    return { ok: true, bytes, status, cause: 'ok', permanent: false };
  } catch (e) {
    return { ok: false, permanent: false, cause: `Street View image download failed (${e instanceof Error ? e.message : String(e)}).` };
  }
}

async function downloadPhoto(admin: Admin, photoPath: string): Promise<{ bytes: Uint8Array; mime: string } | { error: string }> {
  const bucket = photoPath.startsWith('property-art/') ? 'property-art' : 'job-photos';
  const path = photoPath.replace(/^property-art\//, '');
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data) return { error: `Could not read the photo from storage (${error?.message ?? 'missing file'}).` };
  return { bytes: new Uint8Array(await data.arrayBuffer()), mime: data.type || 'image/jpeg' };
}

export interface PropertyArtInput {
  jobId: string;
  photoPath?: string | null;
  force?: boolean;
  queueId?: number | null;
  via: string;
  caller?: string | null;
  /** Epoch ms: nothing new is started after this (edge wall clock). */
  deadline: number;
}

export async function runPropertyArt(admin: Admin, input: PropertyArtInput): Promise<ArtResult> {
  const started = Date.now();
  const { jobId } = input;
  let billed = 0;
  let source = input.photoPath ? 'photo' : 'streetview';

  const done = async (r: Omit<ArtResult, 'billed_calls'>, gemini: ImageOutcome | null = null): Promise<ArtResult> => {
    await recordAttempt(admin, {
      kind: 'property', target: jobId, queue_id: input.queueId ?? null, via: input.via, stage: r.stage,
      ok: r.ok, cause: r.cause, gemini, source, caller: input.caller ?? null, duration_ms: Date.now() - started,
    });
    const now = new Date().toISOString();
    if (r.ok) {
      // the success path already wrote the row
    } else if (r.stage !== 'input' || r.status !== 404) {
      // Failure: keep any existing picture; only a job with no art shows 'failed'.
      const { data: cur } = await admin.from('job_artwork').select('art_path').eq('job_id', jobId).maybeSingle();
      const hasArt = Boolean((cur as { art_path?: string | null } | null)?.art_path);
      await admin
        .from('job_artwork')
        .update({
          ...(hasArt ? { status: 'ready' } : { status: 'failed', error: r.cause }),
          last_cause: r.cause,
          last_stage: r.stage,
          last_attempt_at: now,
          working_since: null,
          updated_at: now,
        })
        .eq('job_id', jobId);
    }
    return { ...r, billed_calls: billed, source };
  };

  const geminiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiKey) {
    return done({ ok: false, status: 503, stage: 'gemini', permanent: true, cause: 'GEMINI_API_KEY is not set on the edge functions (Supabase → Edge Functions → Secrets).' });
  }

  const { data: job, error: jobErr } = await admin
    .from('jobs')
    .select('id, company, address, job_number')
    .eq('id', jobId)
    .maybeSingle();
  if (jobErr) return done({ ok: false, status: 500, stage: 'db', permanent: false, cause: `Could not read the job: ${jobErr.message}` });
  if (!job) return done({ ok: false, status: 404, stage: 'input', permanent: true, cause: 'The job no longer exists.' });
  const jobRow = job as { id: string; company: string; address: string | null; job_number: string | null };
  const address = jobRow.address?.trim() || '';

  // Existing row (keeps its picture while we work).
  const { data: existing } = await admin
    .from('job_artwork')
    .select('status, source_ref, art_path')
    .eq('job_id', jobId)
    .maybeSingle();
  const prev = existing as { status: string; source_ref: string | null; art_path: string | null } | null;
  const sourceRefWanted = input.photoPath ?? address;
  if (!input.force && prev?.status === 'ready' && prev.art_path && prev.source_ref === sourceRefWanted) {
    await recordAttempt(admin, {
      kind: 'property', target: jobId, queue_id: input.queueId ?? null, via: input.via, stage: 'done', ok: true,
      cause: 'Already up to date (same address/photo) — nothing drawn.', source, caller: input.caller ?? null,
      duration_ms: Date.now() - started,
    });
    return { ok: true, status: 200, stage: 'done', cause: 'cached', permanent: false, cached: true, artPath: prev.art_path, billed_calls: 0, source };
  }

  const nowIso = new Date().toISOString();
  if (prev) {
    await admin.from('job_artwork').update({ working_since: nowIso, last_attempt_at: nowIso, updated_at: nowIso }).eq('job_id', jobId);
  } else {
    await admin.from('job_artwork').upsert(
      { job_id: jobId, company: jobRow.company, source, source_ref: sourceRefWanted || null, status: 'pending', working_since: nowIso, last_attempt_at: nowIso, updated_at: nowIso },
      { onConflict: 'job_id' },
    );
  }

  // --- 1. the source picture ------------------------------------------------
  let sourceBytes: Uint8Array | null = null;
  let sourceMime = 'image/jpeg';
  let sourceRef = sourceRefWanted;
  let svCause: string | null = null;
  let svPermanent = false;

  if (input.photoPath) {
    const got = await downloadPhoto(admin, input.photoPath);
    if ('error' in got) return done({ ok: false, status: 400, stage: 'photo', permanent: true, cause: got.error });
    sourceBytes = got.bytes;
    sourceMime = got.mime;
  } else {
    const key = Deno.env.get('GOOGLE_API_KEY');
    if (!address) {
      svCause = 'The job has no address.';
      svPermanent = true;
    } else if (!key) {
      svCause = 'GOOGLE_API_KEY (Street View) is not set on the edge functions.';
      svPermanent = true;
    } else {
      const sv = await streetView(address, key);
      if (sv.ok && sv.bytes) {
        sourceBytes = sv.bytes;
      } else {
        svCause = sv.cause;
        svPermanent = sv.permanent;
      }
    }
    // Fallback: the job's own earliest photo — but only for a job with NO
    // picture yet. A job that already has a Street View cartoon keeps it
    // rather than having it replaced by a cartoon of whatever photo is first
    // (often a meter or a roof close-up).
    const hasGoodArt = Boolean(prev?.art_path) && prev?.status === 'ready';
    if (!sourceBytes && svPermanent && hasGoodArt) {
      return done({ ok: false, status: 502, stage: 'street_view', permanent: true, cause: `${svCause} The existing picture was kept.` });
    }
    if (!sourceBytes && svPermanent) {
      const { data: photos } = await admin
        .from('job_photos')
        .select('storage_path')
        .eq('job_id', jobId)
        .order('created_at', { ascending: true })
        .limit(1);
      const p = (photos as { storage_path: string }[] | null)?.[0];
      if (p?.storage_path) {
        const got = await downloadPhoto(admin, p.storage_path);
        if (!('error' in got)) {
          sourceBytes = got.bytes;
          sourceMime = got.mime;
          source = 'photo';
          sourceRef = p.storage_path;
        }
      }
    }
    if (!sourceBytes) {
      const cause = svPermanent && address ? `${svCause} No job photo to fall back on.` : (svCause ?? 'No source picture.');
      return done({ ok: false, status: svPermanent ? 404 : 502, stage: 'street_view', permanent: svPermanent, cause });
    }
  }

  // --- 2. Gemini -------------------------------------------------------------
  const gem = await generateImage({
    apiKey: geminiKey,
    parts: [{ text: CARTOON_PROMPT }, { inline_data: { mime_type: sourceMime, data: toBase64(sourceBytes) } }],
    aspectRatio: PROPERTY_ASPECT,
    deadline: input.deadline,
    label: `property job=${jobId}`,
  });
  billed += gem.billed_calls;
  if (!gem.ok || !gem.bytes) {
    return done(
      {
        ok: false, status: gem.kind === 'timeout' ? 504 : 502, stage: gem.kind === 'timeout' ? 'timeout' : 'gemini',
        permanent: gem.permanent, cause: gem.cause, retry_after_ms: gem.retry_after_ms,
      },
      gem,
    );
  }

  // --- 3. store under a NEW path, then swap ----------------------------------
  const mime = gem.mime ?? 'image/png';
  const ext = mime.includes('jpeg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
  const artPath = `${jobRow.company}/${jobId}-${Date.now().toString(36)}.${ext}`;
  const { error: upErr } = await admin.storage.from('property-art').upload(artPath, gem.bytes, { contentType: mime, upsert: false });
  if (upErr) return done({ ok: false, status: 500, stage: 'storage', permanent: false, cause: `Could not save the picture to storage: ${upErr.message}` }, gem);

  const fin = new Date().toISOString();
  const { error: rowErr } = await admin
    .from('job_artwork')
    .update({
      art_path: artPath, status: 'ready', error: null, source, source_ref: sourceRef || null,
      working_since: null, last_cause: 'ok', last_stage: 'done', last_attempt_at: fin, updated_at: fin,
    })
    .eq('job_id', jobId);
  if (rowErr) return done({ ok: false, status: 500, stage: 'db', permanent: false, cause: `Picture saved but job_artwork did not update: ${rowErr.message}` }, gem);

  // The old file is no longer referenced by anything (readers sign art_path live).
  if (prev?.art_path && prev.art_path !== artPath) {
    await admin.storage.from('property-art').remove([prev.art_path]).catch(() => undefined);
  }
  const how = input.photoPath
    ? 'Drawn from the chosen photo.'
    : source === 'photo'
      ? `Drawn from the job's first photo because Street View failed: ${svCause}`
      : 'Drawn from Street View.';
  return done({ ok: true, status: 200, stage: 'done', cause: how, permanent: false, artPath }, gem);
}

// ===========================================================================
// Card art — copied verbatim from the original card-art (dc-solar-tcg/tools/generate_art.py)
// ===========================================================================

const CARD_ASPECT = '3:4';

const STYLE =
  'Premium collectible trading card illustration. Richly painted, bold ' +
  'saturated colors, dramatic lighting, crisp details, dynamic low-angle ' +
  'composition. The confident energy of 1990s holographic sports cards ' +
  'fused with modern fantasy TCG card art. Warm Kansas-Missouri light, ' +
  'big midwestern skies. ABSOLUTELY NO text, letters, numbers, logos, ' +
  'watermarks, borders, or frames in the image — pure full-bleed artwork ' +
  'only. Portrait composition. Scene: ';

const TYPE_NOTES: Record<string, string> = {
  job: ' Emphasize the location and the scale of the work; make the rooftop or site the hero.',
  crew: ' Character portrait, waist-up or full body, larger than life, strong silhouette, hero framing.',
  tool: ' Dramatic object portrait, the item presented like a legendary artifact.',
  event: ' Dynamic scene mid-action, weather and motion, cinematic moment.',
  special: ' Mythic, glowing, one-of-a-kind aura.',
};

const RARITY_COLOR: Record<string, string> = {
  common: 'silver-white and polished-steel',
  uncommon: 'vivid emerald-green',
  rare: 'brilliant sapphire-blue',
  legendary: 'blazing golden-orange',
  secret: 'electric violet-magenta',
};

function burstNote(rarity: string | null): string {
  const color = RARITY_COLOR[rarity ?? ''] ?? 'radiant multicolor';
  return (
    ` Dynamic ${color} energy effects dash through the artwork like the interior ` +
    `artwork of a modern Pokemon ex trading card: glowing diagonal slashes, speed lines, ` +
    `crackling arcs and sparkling particle trails in ${color} tones sweeping across and ` +
    'around the subject, kinetic composition, the energy clearly interacting ' +
    'with the scene. The energy must read as DIRECTIONAL streaks — never as a radial ' +
    'burst: no sunburst or starburst graphic, no radiating ray fan, no glowing orb, ' +
    'medallion or lens-flare star tucked into a corner or behind the subject. ' +
    '(Real sunlight in the sky is fine; a decorative sun-shaped graphic is not.) ' +
    'Render ONLY the full-bleed artwork itself — never draw the trading card ' +
    'as a physical object: no card borders, rounded card corners, tables, or backgrounds ' +
    'behind a card.'
  );
}

export interface CardArtInput {
  cardId: string;
  force?: boolean;
  queueId?: number | null;
  via: string;
  caller?: string | null;
  deadline: number;
}

export async function runCardArt(admin: Admin, input: CardArtInput): Promise<ArtResult> {
  const started = Date.now();
  const { cardId } = input;
  let source = 'prompt';
  const done = async (r: Omit<ArtResult, 'billed_calls'>, gemini: ImageOutcome | null = null): Promise<ArtResult> => {
    await recordAttempt(admin, {
      kind: 'card', target: cardId, queue_id: input.queueId ?? null, via: input.via, stage: r.stage, ok: r.ok,
      cause: r.cause, gemini, source, caller: input.caller ?? null, duration_ms: Date.now() - started,
    });
    return { ...r, billed_calls: gemini?.billed_calls ?? 0, source };
  };

  const { data: cardRow, error: cardErr } = await admin
    .from('cards')
    .select('id, company, card_type, title, rarity, art_prompt, art_path, job_id, version')
    .eq('id', cardId)
    .maybeSingle();
  if (cardErr) return done({ ok: false, status: 500, stage: 'db', permanent: false, cause: `Could not read the card: ${cardErr.message}` });
  const card = cardRow as {
    id: string; company: string; card_type: string; title: string; rarity: string | null;
    art_prompt: string | null; art_path: string | null; job_id: string | null; version: number | null;
  } | null;
  if (!card) return done({ ok: false, status: 404, stage: 'input', permanent: true, cause: `There is no card called "${cardId}".` });

  if (card.art_path && !input.force) {
    return { ok: true, status: 200, stage: 'done', cause: 'cached', permanent: false, cached: true, artPath: card.art_path, version: card.version ?? 1, billed_calls: 0, source };
  }

  const geminiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiKey) return done({ ok: false, status: 503, stage: 'gemini', permanent: true, cause: 'GEMINI_API_KEY is not set on the edge functions.' });

  // House art, when this card is a real job's and the job has a ready cartoon.
  let houseBytes: Uint8Array | null = null;
  let houseMime = 'image/png';
  if (card.job_id) {
    const { data: artRow } = await admin.from('job_artwork').select('status, art_path').eq('job_id', card.job_id).maybeSingle();
    const artwork = artRow as { status: string; art_path: string | null } | null;
    if (artwork?.art_path && artwork.status === 'ready') {
      const { data: file } = await admin.storage.from('property-art').download(artwork.art_path);
      if (file) {
        houseBytes = new Uint8Array(await file.arrayBuffer());
        houseMime = file.type || 'image/png';
        source = 'house';
      }
    }
  }
  if (!houseBytes && !card.art_prompt?.trim()) {
    return done({ ok: false, status: 400, stage: 'input', permanent: true, cause: `${card.title} has no art prompt and its job has no house picture — write an art prompt on the card first.` });
  }

  const burst = burstNote(card.rarity);
  const prompt = houseBytes
    ? 'Use the attached flat cartoon house illustration as the exact base scene: keep the ' +
      'house, landscaping, layout, colors and clean flat vector style completely unchanged ' +
      'and clearly recognizable. Do not repaint or restyle the house.' +
      burst +
      ' Absolutely no text, letters, numbers, logos, watermarks, borders or frames.'
    : STYLE + card.art_prompt!.trim() + (TYPE_NOTES[card.card_type] ?? '') + burst;

  const parts: Record<string, unknown>[] = [];
  if (houseBytes) parts.push({ inline_data: { mime_type: houseMime, data: toBase64(houseBytes) } });
  parts.push({ text: prompt });

  const gem = await generateImage({ apiKey: geminiKey, parts, aspectRatio: CARD_ASPECT, deadline: input.deadline, label: `card id=${card.id}` });
  if (!gem.ok || !gem.bytes) {
    return done(
      { ok: false, status: gem.kind === 'timeout' ? 504 : 502, stage: gem.kind === 'timeout' ? 'timeout' : 'gemini', permanent: gem.permanent, cause: gem.cause, retry_after_ms: gem.retry_after_ms },
      gem,
    );
  }

  const mime = gem.mime ?? 'image/png';
  const ext = mime.includes('webp') ? 'webp' : mime.includes('jpeg') ? 'jpg' : 'png';
  const version = (card.version ?? 1) + 1;
  // New file per version: the old picture stays served until the swap below.
  const artPath = `${card.id}-v${version}-${Date.now().toString(36)}.${ext}`;
  const { error: upErr } = await admin.storage.from('cards').upload(artPath, gem.bytes, { contentType: mime, upsert: false });
  if (upErr) return done({ ok: false, status: 500, stage: 'storage', permanent: false, cause: `Could not save the card art: ${upErr.message}` }, gem);

  const { error: updErr } = await admin.from('cards').update({ art_path: artPath, version, updated_at: new Date().toISOString() }).eq('id', card.id);
  if (updErr) return done({ ok: false, status: 500, stage: 'db', permanent: false, cause: `Art saved but the card did not update: ${updErr.message}` }, gem);

  return done({ ok: true, status: 200, stage: 'done', cause: `Drawn from ${source === 'house' ? "the job's house picture" : 'the art prompt'}.`, permanent: false, artPath, version }, gem);
}
