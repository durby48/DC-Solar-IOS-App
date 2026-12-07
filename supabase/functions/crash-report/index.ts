/**
 * crash-report — receives crash reports from phones that CANNOT sign in.
 *
 * Why (2026-12-07): Garrett, Harry and Tyler (all on iOS 27) crash on launch and
 * never reach sign-in, so `client_diagnostics` (insert needs a session) never
 * heard from them. lib/diagnostics.ts now posts last launch's fatal error and
 * launch marker here at the very start of the next launch, before auth.
 *
 * AUTH: verify_jwt OFF on purpose (a crashing phone has no session). The app
 * sends the public anon key as `apikey`, like every Supabase call. Rows land in
 * client_diagnostics with email `unverified:<hint>` — the hint is whatever the
 * phone remembered from its last sign-in and is NOT proof of identity.
 * Abuse limits: POST only, body ≤ 8 KB, kind allowlist, detail ≤ 20 keys, values
 * clipped, and at most 30 rows per hint per hour.
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

const KINDS = new Set(['js_error', 'launch_report']);
const MAX_BODY = 8 * 1024;

function clip(v: unknown, n = 600): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v).slice(0, n);
}

Deno.serve(async (req) => {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'apikey, content-type, authorization, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });

  const raw = await req.text();
  if (raw.length > MAX_BODY) return new Response('too large', { status: 413, headers: cors });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response('bad json', { status: 400, headers: cors });
  }

  const reports = Array.isArray(body.reports) ? body.reports.slice(0, 4) : [];
  const hintRaw = typeof body.email_hint === 'string' ? body.email_hint.trim().toLowerCase() : '';
  const hint = /^[^\s@]{1,64}@[^\s@]{1,100}$/.test(hintRaw) ? hintRaw : 'unknown';
  const email = `unverified:${hint}`;
  const platform = body.platform === 'ios' || body.platform === 'android' ? body.platform : 'other';

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin
    .from('client_diagnostics')
    .select('id', { count: 'exact', head: true })
    .eq('email', email)
    .gte('created_at', since);
  if ((count ?? 0) >= 30) return new Response(JSON.stringify({ ok: true, throttled: true }), { headers: cors });

  const rows = [];
  for (const r of reports as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object' || !KINDS.has(String(r.kind))) continue;
    const detailIn = r.detail && typeof r.detail === 'object' ? (r.detail as Record<string, unknown>) : {};
    const detail: Record<string, unknown> = { unverified: true, via: 'crash-report' };
    for (const [k, v] of Object.entries(detailIn).slice(0, 20)) detail[k.slice(0, 40)] = clip(v);
    rows.push({
      company: 'dc-solar',
      email,
      kind: String(r.kind),
      ok: false,
      detail,
      app_version: String(clip(r.app_version, 40) ?? '?'),
      runtime: String(clip(r.runtime, 60) ?? '?'),
      platform,
    });
  }
  if (!rows.length) return new Response(JSON.stringify({ ok: true, saved: 0 }), { headers: cors });
  const { error } = await admin.from('client_diagnostics').insert(rows);
  console.log(JSON.stringify({ fn: 'crash-report', email, saved: error ? 0 : rows.length, error: error?.message }));
  return new Response(JSON.stringify({ ok: !error, saved: error ? 0 : rows.length }), {
    status: error ? 500 : 200,
    headers: { ...cors, 'content-type': 'application/json' },
  });
});
