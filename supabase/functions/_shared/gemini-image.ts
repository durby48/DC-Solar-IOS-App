/**
 * One Gemini image call, done properly (2026-12-07).
 *
 * Used by property-art, card-art, marketing-art and art-worker. Before this
 * file each of them made ONE bare fetch with no timeout and no retry, and read
 * only `candidates[0].content.parts`, so a safety block, a quota error and an
 * empty answer all reached the user as "Gemini returned no image".
 *
 * What this adds:
 *   - generationConfig.responseModalities ['IMAGE'] (the documented knob that
 *     tells an image model to answer with an image). A 400 that complains about
 *     modalities is retried once with ['TEXT', 'IMAGE'].
 *   - An AbortSignal timeout per attempt (90 s, or less when the caller's
 *     deadline is closer — an edge function is killed at its wall clock).
 *   - Up to 3 attempts on 429 / 500 / 502 / 503 / 504 / timeout / network /
 *     empty answer, with exponential backoff + jitter, honouring Google's own
 *     RetryInfo.retryDelay when it sends one.
 *   - A structured outcome: http_status, finish_reason, block_reason, the
 *     model's own words, attempts, ms, and ONE plain-English `cause` that says
 *     exactly what went wrong. `permanent` says whether retrying can help.
 *   - The model comes from the optional GEMINI_IMAGE_MODEL secret, defaulting
 *     to gemini-3.1-flash-image (chosen 2026-08-04 by side-by-side test).
 *
 * The API key never reaches a log line or a cause string.
 */

export const DEFAULT_IMAGE_MODEL = 'gemini-3.1-flash-image';

export function imageModel(): string {
  return Deno.env.get('GEMINI_IMAGE_MODEL')?.trim() || DEFAULT_IMAGE_MODEL;
}

export type ImageErrorKind =
  | 'ok'
  | 'rate_limit'
  | 'server'
  | 'timeout'
  | 'network'
  | 'blocked'
  | 'no_image'
  | 'bad_request'
  | 'auth'
  | 'not_found'
  | 'config';

export interface ImageOutcome {
  ok: boolean;
  bytes: Uint8Array | null;
  mime: string | null;
  model: string;
  http_status: number | null;
  finish_reason: string | null;
  block_reason: string | null;
  /** Whatever text the model wrote instead of (or beside) the picture. */
  model_text: string | null;
  /** HTTP attempts made (a modality fallback counts). */
  attempts: number;
  /** Attempts that came back 200 — the ones Google bills. */
  billed_calls: number;
  ms: number;
  kind: ImageErrorKind;
  /** Plain English. Safe to show to Devon and to store. */
  cause: string;
  /** True when retrying the same request cannot help (safety block, bad key, bad request). */
  permanent: boolean;
  /** When Google asked us to wait, how long (ms). */
  retry_after_ms: number | null;
}

export interface ImageRequest {
  apiKey: string;
  /** Gemini `parts`: inline_data images and/or { text }. */
  parts: Record<string, unknown>[];
  aspectRatio?: string;
  /** Epoch ms after which no new attempt is started (the caller's wall clock). */
  deadline?: number;
  maxAttempts?: number;
  /** Per-attempt timeout ceiling. */
  attemptTimeoutMs?: number;
  /** Short label for the log line: "property-art job=<uuid>". Never an address. */
  label?: string;
}

const SAFETY_FINISH = new Set([
  'SAFETY',
  'IMAGE_SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION',
]);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** "23s" / "1.5s" → ms. */
function parseDelay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^([\d.]+)s$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? Math.round(n * 1000) : null;
}

interface GoogleError {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    details?: { '@type'?: string; retryDelay?: string; reason?: string }[];
  };
}

function shorten(s: string, n = 240): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function explainHttp(status: number, body: GoogleError | null, raw: string, model: string): {
  kind: ImageErrorKind;
  cause: string;
  permanent: boolean;
} {
  const msg = shorten(body?.error?.message ?? raw ?? '');
  const gStatus = body?.error?.status ?? '';
  if (status === 429) {
    const quota = /quota|billing|credit|prepa|exceeded your current/i.test(msg);
    return {
      kind: 'rate_limit',
      cause: quota
        ? `Gemini quota or prepaid credit is used up (429 ${gStatus}): ${msg}`
        : `Gemini rate limit hit (429 ${gStatus}) — too many requests; will retry: ${msg}`,
      permanent: false,
    };
  }
  if (status === 400) {
    if (/api key|API_KEY/i.test(msg)) {
      return { kind: 'auth', cause: `Gemini API key rejected (400): ${msg}`, permanent: true };
    }
    if (/location is not supported|FAILED_PRECONDITION/i.test(msg + gStatus)) {
      return { kind: 'config', cause: `Gemini refused the request (400 ${gStatus}): ${msg}`, permanent: true };
    }
    return { kind: 'bad_request', cause: `Gemini rejected the request as invalid (400 ${gStatus}): ${msg}`, permanent: true };
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      cause: `Gemini API key rejected (${status} ${gStatus}) — check GEMINI_API_KEY and its API restrictions: ${msg}`,
      permanent: true,
    };
  }
  if (status === 404) {
    return {
      kind: 'not_found',
      cause: `Gemini model "${model}" was not found (404) — set GEMINI_IMAGE_MODEL to a current image model: ${msg}`,
      permanent: true,
    };
  }
  if (status >= 500) {
    return {
      kind: 'server',
      cause: `Gemini server error (${status} ${gStatus}) — Google's side, temporary: ${msg}`,
      permanent: false,
    };
  }
  return { kind: 'bad_request', cause: `Gemini answered HTTP ${status} ${gStatus}: ${msg}`, permanent: true };
}

interface Candidate {
  finishReason?: string;
  finishMessage?: string;
  content?: {
    parts?: {
      text?: string;
      thought?: boolean;
      inline_data?: { data?: string; mime_type?: string };
      inlineData?: { data?: string; mimeType?: string };
    }[];
  };
}

/** One request, many outcomes — always resolves, never throws. */
export async function generateImage(req: ImageRequest): Promise<ImageOutcome> {
  const model = imageModel();
  const started = Date.now();
  const deadline = req.deadline ?? started + 140_000;
  const maxAttempts = req.maxAttempts ?? 3;
  const ceiling = req.attemptTimeoutMs ?? 90_000;

  let modalities: string[] = ['IMAGE'];
  let modalityFallbackUsed = false;
  let attempts = 0;
  let billed = 0;
  let last: Omit<ImageOutcome, 'attempts' | 'billed_calls' | 'ms' | 'model'> | null = null;

  const finish = (o: Omit<ImageOutcome, 'attempts' | 'billed_calls' | 'ms' | 'model'>): ImageOutcome => {
    const out: ImageOutcome = { ...o, model, attempts, billed_calls: billed, ms: Date.now() - started };
    console.log(
      JSON.stringify({
        evt: 'gemini_image',
        label: req.label ?? null,
        ok: out.ok,
        model,
        http_status: out.http_status,
        finish_reason: out.finish_reason,
        block_reason: out.block_reason,
        kind: out.kind,
        attempts: out.attempts,
        billed_calls: out.billed_calls,
        ms: out.ms,
        cause: out.ok ? null : out.cause,
      }),
    );
    return out;
  };

  let tries = 0;
  while (tries < maxAttempts) {
    const remaining = deadline - Date.now();
    const timeout = Math.min(ceiling, remaining - 3_000);
    if (timeout < 15_000) {
      if (last) break;
      return finish({
        ok: false, bytes: null, mime: null, http_status: null, finish_reason: null, block_reason: null,
        model_text: null, kind: 'timeout', permanent: false, retry_after_ms: null,
        cause: 'Not enough time left in this run to call Gemini (worker wall-clock); requeued.',
      });
    }
    tries++;
    attempts++;

    let res: Response;
    try {
      res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': req.apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: req.parts }],
            generationConfig: {
              responseModalities: modalities,
              ...(req.aspectRatio ? { imageConfig: { aspectRatio: req.aspectRatio } } : {}),
            },
          }),
          signal: AbortSignal.timeout(timeout),
        },
      );
    } catch (e) {
      const name = (e as { name?: string })?.name ?? '';
      const isTimeout = name === 'TimeoutError' || name === 'AbortError';
      last = {
        ok: false, bytes: null, mime: null, http_status: null, finish_reason: null, block_reason: null,
        model_text: null, permanent: false, retry_after_ms: null,
        kind: isTimeout ? 'timeout' : 'network',
        cause: isTimeout
          ? `Gemini did not answer within ${Math.round(timeout / 1000)} s (timed out).`
          : `Could not reach Gemini (network error: ${shorten(e instanceof Error ? e.message : String(e), 160)}).`,
      };
      if (tries < maxAttempts) await backoff(tries, null, deadline);
      continue;
    }

    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let body: GoogleError | null = null;
      try {
        body = JSON.parse(raw) as GoogleError;
      } catch {
        body = null;
      }
      // Some models only accept TEXT+IMAGE. Retry once, free of the attempt budget.
      if (res.status === 400 && !modalityFallbackUsed && /modalit/i.test(body?.error?.message ?? raw)) {
        modalityFallbackUsed = true;
        modalities = ['TEXT', 'IMAGE'];
        tries--;
        continue;
      }
      const retryDelay =
        body?.error?.details?.map((d) => parseDelay(d.retryDelay)).find((d) => d !== null) ?? null;
      const ex = explainHttp(res.status, body, raw, model);
      last = {
        ok: false, bytes: null, mime: null, http_status: res.status, finish_reason: null, block_reason: null,
        model_text: null, kind: ex.kind, cause: ex.cause, permanent: ex.permanent, retry_after_ms: retryDelay,
      };
      if (!RETRYABLE_STATUS.has(res.status) || ex.permanent) break;
      // A quota exhaustion will not clear in seconds; don't burn the run on it.
      if (/quota or prepaid credit/.test(ex.cause) && (retryDelay ?? 0) > 30_000) break;
      if (tries < maxAttempts) {
        const waited = await backoff(tries, retryDelay, deadline);
        if (!waited) break; // Google asked for a longer wait than this run has left
      }
      continue;
    }

    billed++;
    let json: { candidates?: Candidate[]; promptFeedback?: { blockReason?: string; blockReasonMessage?: string } };
    try {
      json = await res.json();
    } catch {
      last = {
        ok: false, bytes: null, mime: null, http_status: 200, finish_reason: null, block_reason: null,
        model_text: null, kind: 'server', permanent: false, retry_after_ms: null,
        cause: 'Gemini answered 200 but the body was not valid JSON.',
      };
      if (tries < maxAttempts) await backoff(tries, null, deadline);
      continue;
    }

    const block = json.promptFeedback?.blockReason ?? null;
    const cand = json.candidates?.[0];
    const finishReason = cand?.finishReason ?? null;
    const parts = cand?.content?.parts ?? [];
    const text = parts
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text as string)
      .join(' ')
      .trim();
    // Gemini 3 image models can return "thought" draft images; the answer is the last non-thought one.
    let data: string | null = null;
    let mime = 'image/png';
    for (const p of parts) {
      if (p.thought) continue;
      const inline = p.inline_data ?? p.inlineData;
      const d = (inline as { data?: string } | undefined)?.data;
      if (d) {
        data = d;
        mime =
          (inline as { mime_type?: string }).mime_type ?? (inline as { mimeType?: string }).mimeType ?? 'image/png';
      }
    }

    if (data) {
      let bytes: Uint8Array;
      try {
        bytes = fromBase64(data);
      } catch {
        last = {
          ok: false, bytes: null, mime: null, http_status: 200, finish_reason: finishReason, block_reason: block,
          model_text: text || null, kind: 'server', permanent: false, retry_after_ms: null,
          cause: 'Gemini returned an image that could not be decoded (bad base64).',
        };
        continue;
      }
      return finish({
        ok: true, bytes, mime, http_status: 200, finish_reason: finishReason, block_reason: block,
        model_text: text ? shorten(text, 300) : null, kind: 'ok', permanent: false, retry_after_ms: null,
        cause: 'ok',
      });
    }

    const said = text ? ` The model said: "${shorten(text, 200)}"` : '';
    if (block) {
      return finish({
        ok: false, bytes: null, mime: null, http_status: 200, finish_reason: finishReason, block_reason: block,
        model_text: text || null, kind: 'blocked', permanent: true, retry_after_ms: null,
        cause: `Gemini blocked the prompt for safety (blockReason ${block}${json.promptFeedback?.blockReasonMessage ? `: ${shorten(json.promptFeedback.blockReasonMessage, 120)}` : ''}).${said}`,
      });
    }
    if (finishReason && SAFETY_FINISH.has(finishReason)) {
      return finish({
        ok: false, bytes: null, mime: null, http_status: 200, finish_reason: finishReason, block_reason: null,
        model_text: text || null, kind: 'blocked', permanent: true, retry_after_ms: null,
        cause: `Gemini refused to draw this picture (finishReason ${finishReason}${cand?.finishMessage ? `: ${shorten(cand.finishMessage, 120)}` : ''}).${said}`,
      });
    }
    last = {
      ok: false, bytes: null, mime: null, http_status: 200, finish_reason: finishReason, block_reason: null,
      model_text: text || null, kind: 'no_image', permanent: false, retry_after_ms: null,
      cause: !cand
        ? 'Gemini answered with no candidates at all (no image, no reason given).'
        : `Gemini answered without an image (finishReason ${finishReason ?? 'none'}).${said}`,
    };
    if (tries < maxAttempts) await backoff(tries, null, deadline);
  }

  const out = last!;
  if (attempts > 1 && !out.permanent) out.cause = `${out.cause} (after ${attempts} attempts)`;
  return finish(out);
}

/** Exponential backoff with jitter; honours retryDelay. False when it cannot fit before the deadline. */
async function backoff(attempt: number, retryDelayMs: number | null, deadline: number): Promise<boolean> {
  const exp = 2_000 * 2 ** (attempt - 1); // 2 s, 4 s, 8 s
  const jitter = Math.floor(Math.random() * 1_000);
  const wait = Math.max(exp + jitter, retryDelayMs ?? 0);
  if (Date.now() + wait + 20_000 > deadline) return false;
  await sleep(wait);
  return true;
}

/** Uint8Array → base64 without blowing the stack on large images. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}
