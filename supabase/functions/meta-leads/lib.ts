/** meta-leads core. No Deno.serve here, so tests can import it. See index.ts. */

export const GRAPH = 'https://graph.facebook.com/v27.0';

export interface Config {
  pageId: string;
  pageToken: string;
  appSecret: string;
  verifyToken: string;
  syncSecret: string;
}

export interface MetaLead {
  id: string;
  created_time?: string;
  form_id?: string;
  ad_name?: string;
  campaign_name?: string;
  platform?: string;
  field_data?: { name: string; values?: string[] }[];
}

/** Parameters of public.intake_lead. Consent is deliberately never sent. */
export interface IntakeArgs {
  /** 'facebook', or 'facebook · <list>'. The CRM's Source filter lists each one. */
  p_source: string;
  p_source_ref: string;
  p_name: string | null;
  p_phone: string | null;
  p_email: string | null;
  p_address: string | null;
  p_message: string | null;
  p_submitted_at: string;
}

export interface Deps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  intake: (args: IntakeArgs) => Promise<{ outcome: string }>;
  now: () => Date;
}

const enc = new TextEncoder();

async function hmacHex(secret: string, payload: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, payload as BufferSource));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function constantTimeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const NAME = ['full_name', 'name'];
const PHONE = ['phone_number', 'phone', 'work_phone_number'];
const EMAIL = ['email', 'work_email'];
const ADDRESS = ['street_address', 'address', 'city', 'state', 'province', 'zip_code', 'zip', 'post_code'];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Which of the four sales lists the lead belongs to, from the form's three
 * routing questions ("Facebook Ads/DC Solar lead form for Meta.pdf"). Meta may
 * send text or slugs, so both are normalised. Null when the answers don't say:
 * never guess a list.
 */
export function leadList(fields: MetaLead['field_data']): string | null {
  const answer = (question: string) =>
    norm((fields ?? []).find((f) => norm(f.name).includes(question))?.values?.join(' ') ?? '');
  const who = answer('best describes you');
  if (/\b(roofer|contractor)\b/.test(who)) return 'Contractors';
  if (!who.startsWith('homeowner')) return null;
  const panels = answer('have solar panels on your home');
  if (/^yes\b/.test(panels)) return 'Detach & reset';
  if (!/^no\b/.test(panels)) return null;
  const adding = answer('looking to add solar');
  if (/^yes\b/.test(adding)) return 'New install';
  return adding.startsWith('just looking') ? 'Non-solar' : null;
}

export function toIntake(lead: MetaLead, now: Date): IntakeArgs {
  const answers = new Map<string, string>();
  for (const f of lead.field_data ?? []) {
    const v = (f.values ?? []).map((s) => String(s).trim()).filter(Boolean).join(', ');
    if (v) answers.set(f.name.toLowerCase(), v);
  }
  const used = new Set<string>();
  const first = (keys: string[]) => {
    const hit = keys.find((k) => answers.has(k));
    if (!hit) return null;
    used.add(hit);
    return answers.get(hit)!;
  };
  let name = first(NAME);
  if (!name) name = [first(['first_name']), first(['last_name'])].filter(Boolean).join(' ') || null;
  const phone = first(PHONE);
  const email = first(EMAIL);
  const address = ADDRESS.map((k) => first([k])).filter(Boolean).join(', ') || null;

  // Everything else the person answered goes into the notes, so no custom
  // question on the form is ever lost.
  const lines = [...answers].filter(([k]) => !used.has(k)).map(([k, v]) => `${k.replaceAll('_', ' ')}: ${v}`);
  const list = leadList(lead.field_data);
  if (list) lines.unshift(`List: ${list}`);
  if (lead.campaign_name) lines.push(`Campaign: ${lead.campaign_name}`);
  if (lead.ad_name) lines.push(`Ad: ${lead.ad_name}`);
  if (lead.platform) lines.push(`Platform: ${lead.platform}`);

  const t = Date.parse((lead.created_time ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return {
    p_source: list ? `facebook · ${list}` : 'facebook',
    p_source_ref: `meta_lead:${lead.id}`,
    p_name: name,
    p_phone: phone,
    p_email: email,
    p_address: address,
    p_message: lines.join('\n') || null,
    p_submitted_at: (Number.isNaN(t) ? now : new Date(t)).toISOString(),
  };
}

const BASIC = 'id,created_time,form_id,field_data';
const FULL = `${BASIC},ad_name,campaign_name,platform`;

async function graph(path: string, params: Record<string, string>, cfg: Config, deps: Deps) {
  const url = new URL(`${GRAPH}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('appsecret_proof', await hmacHex(cfg.appSecret, enc.encode(cfg.pageToken)));
  const res = await deps.fetch(url.toString(), { headers: { Authorization: `Bearer ${cfg.pageToken}` } });
  const body = await res.json().catch(() => ({}));
  // Meta's message only: never the URL, the token or the lead's details.
  if (!res.ok) throw new Error(`graph ${res.status}: ${String(body?.error?.message ?? 'unknown').slice(0, 200)}`);
  return body;
}

/** Campaign/ad names need more ad access than the lead does: fall back without them. */
async function withFallback<T>(read: (fields: string) => Promise<T>): Promise<T> {
  try {
    return await read(FULL);
  } catch {
    return await read(BASIC);
  }
}

export async function syncRecent(cfg: Config, deps: Deps, days: number) {
  const since = Math.floor(deps.now().getTime() / 1000) - days * 86400;
  const counts = { forms: 0, created: 0, duplicate: 0, failed: 0 };
  const pages = async function* (path: string, params: Record<string, string>) {
    let after = '';
    do {
      const body = await graph(path, after ? { ...params, after } : params, cfg, deps);
      yield* body.data ?? [];
      after = body.paging?.next ? body.paging?.cursors?.after ?? '' : '';
    } while (after);
  };
  for await (const form of pages(`${cfg.pageId}/leadgen_forms`, { fields: 'id', limit: '50' })) {
    counts.forms++;
    const filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: since }]);
    const leads = await withFallback(async (fields) => {
      const out: MetaLead[] = [];
      for await (const l of pages(`${form.id}/leads`, { fields, filtering, limit: '100' })) out.push(l);
      return out;
    });
    for (const lead of leads) {
      try {
        const { outcome } = await deps.intake(toIntake(lead, deps.now()));
        if (outcome === 'duplicate') counts.duplicate++;
        else counts.created++;
      } catch (e) {
        counts.failed++;
        console.error('meta-leads sync', lead.id, (e as Error).message);
      }
    }
  }
  return counts;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export async function handle(req: Request, cfg: Config, deps: Deps): Promise<Response> {
  const missing = Object.entries(cfg).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return json({ ok: false, code: 'not_configured', missing }, 503);
  const url = new URL(req.url);

  // Meta's one-time address check.
  if (req.method === 'GET') {
    const q = url.searchParams;
    if (q.get('hub.mode') !== 'subscribe' || !constantTimeEqual(q.get('hub.verify_token') ?? '', cfg.verifyToken)) {
      return json({ ok: false, code: 'bad_verify_token' }, 403);
    }
    return new Response(q.get('hub.challenge') ?? '', { headers: { 'content-type': 'text/plain' } });
  }
  if (req.method !== 'POST') return json({ ok: false }, 405);

  // Catch-up: leads from before the connection, or any Meta failed to deliver.
  const syncHeader = req.headers.get('x-meta-leads-secret');
  if (syncHeader !== null) {
    if (!constantTimeEqual(syncHeader, cfg.syncSecret)) return json({ ok: false }, 401);
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 3));
    try {
      const counts = await syncRecent(cfg, deps, days);
      return json({ ok: counts.failed === 0, ...counts }, counts.failed ? 502 : 200);
    } catch (e) {
      console.error('meta-leads sync', (e as Error).message);
      return json({ ok: false, error: (e as Error).message }, 502);
    }
  }

  const raw = new Uint8Array(await req.arrayBuffer());
  const expected = `sha256=${await hmacHex(cfg.appSecret, raw)}`;
  if (!constantTimeEqual(req.headers.get('x-hub-signature-256') ?? '', expected)) {
    return json({ ok: false, code: 'bad_signature' }, 401);
  }
  // Ids are 15+ digits and may arrive as bare numbers; quote them before
  // parsing so JavaScript cannot round them.
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(raw).replace(/("(?:leadgen_id|page_id)"\s*:\s*)(\d+)/g, '$1"$2"'));
  } catch {
    return json({ ok: false, code: 'bad_json' }, 400);
  }

  const ids = new Set<string>();
  for (const entry of body?.entry ?? []) {
    for (const c of entry?.changes ?? []) {
      if (c?.field !== 'leadgen' || String(c.value?.page_id) !== cfg.pageId) continue;
      const id = String(c.value?.leadgen_id ?? '');
      if (/^\d+$/.test(id)) ids.add(id);
    }
  }
  let failed = 0;
  for (const id of ids) {
    try {
      const lead: MetaLead = await withFallback((fields) => graph(id, { fields }, cfg, deps));
      await deps.intake(toIntake({ ...lead, id }, deps.now()));
    } catch (e) {
      failed++;
      console.error('meta-leads', id, (e as Error).message);
    }
  }
  // Not 200 → Meta retries for up to 36 hours. Safe: intake_lead de-duplicates.
  return json({ ok: failed === 0, received: ids.size, failed }, failed ? 500 : 200);
}
