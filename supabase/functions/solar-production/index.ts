/**
 * solar-production — production estimates for the solar proposal tool
 * (2026-12-14, app/src/lib/solar/production.ts).
 *
 *   POST { lat, lng, system_capacity_kw, tilt, azimuth, array_type?, module_type?, losses?,
 *          arrays?: [{ share, tilt, azimuth }] }
 *     → { ok: true, source: 'pvwatts', ac_monthly: [12], ac_annual, solrad_monthly: [12],
 *         solrad_annual, station, arrays: [...], warnings }
 *     Calls NREL PVWatts v8 once per array (an east-west system is two arrays,
 *     each share × the capacity) and sums the monthly AC kWh. With no `arrays`
 *     the whole capacity is one array at `tilt` / `azimuth`.
 *
 *   POST { action: 'geocode', address }
 *     → { ok: true, lat, lng, approx, matched } — US Census, then Nominatim
 *     (the same two lookups geocode-addresses uses for the Lead map).
 *
 * Errors come back as { ok: false, code, error } with a 4xx/5xx status so the
 * app can fall back to its placeholder yield table and say why.
 *
 * verify_jwt ON; owner / operator / sales / sales_manager (or a developer).
 * Endpoint: developer.nlr.gov (NREL moved PVWatts off developer.nrel.gov).
 * Optional secret NREL_API_KEY (else NREL's DEMO_KEY, which is rate-limited
 * per IP — set a real key before regular use).
 */

import { createClient } from 'jsr:@supabase/supabase-js@2';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const PVWATTS = 'https://developer.nlr.gov/api/pvwatts/v8.json';
const ALLOWED_ROLES = new Set(['owner', 'operator', 'sales', 'sales_manager']);

function json(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...CORS_HEADERS } });
}
const fail = (status: number, code: string, error: string) => json({ ok: false, code, error }, status);

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

interface ArrayIn {
  share: number;
  tilt: number;
  azimuth: number;
}

interface PvwattsOut {
  ac_monthly: number[];
  ac_annual: number;
  solrad_monthly: number[];
  solrad_annual: number;
  station: Record<string, unknown> | null;
  warnings: string[];
}

async function pvwatts(params: {
  key: string;
  lat: number;
  lng: number;
  kw: number;
  tilt: number;
  azimuth: number;
  arrayType: number;
  moduleType: number;
  losses: number;
}): Promise<PvwattsOut> {
  const q = new URLSearchParams({
    api_key: params.key,
    lat: String(params.lat),
    lon: String(params.lng),
    system_capacity: String(Math.max(0.05, Math.round(params.kw * 1000) / 1000)),
    module_type: String(params.moduleType),
    losses: String(params.losses),
    array_type: String(params.arrayType),
    tilt: String(params.tilt),
    azimuth: String(((params.azimuth % 360) + 360) % 360),
    timeframe: 'monthly',
  });
  const res = await fetch(`${PVWATTS}?${q.toString()}`, { signal: AbortSignal.timeout(25_000) });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`PVWatts answered ${res.status} with something that is not JSON.`);
  }
  const errors = (body.errors as string[] | undefined) ?? [];
  if (!res.ok || errors.length) {
    const msg = errors.join('; ') || (body.error as { message?: string } | undefined)?.message || `HTTP ${res.status}`;
    throw new Error(`PVWatts: ${msg}`);
  }
  const outputs = (body.outputs ?? {}) as Record<string, unknown>;
  const ac = (outputs.ac_monthly as number[] | undefined) ?? [];
  if (ac.length !== 12) throw new Error('PVWatts returned no monthly output.');
  return {
    ac_monthly: ac.map(Number),
    ac_annual: Number(outputs.ac_annual ?? ac.reduce((a, b) => a + Number(b), 0)),
    solrad_monthly: ((outputs.solrad_monthly as number[] | undefined) ?? []).map(Number),
    solrad_annual: Number(outputs.solrad_annual ?? 0),
    station: (body.station_info as Record<string, unknown> | undefined) ?? null,
    warnings: (body.warnings as string[] | undefined) ?? [],
  };
}

async function census(address: string): Promise<{ lat: number; lng: number; matched: string } | null> {
  try {
    const url =
      'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=' +
      encodeURIComponent(address);
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      result?: { addressMatches?: { matchedAddress?: string; coordinates?: { x: number; y: number } }[] };
    };
    const m = data.result?.addressMatches?.[0];
    return m?.coordinates ? { lat: m.coordinates.y, lng: m.coordinates.x, matched: m.matchedAddress ?? address } : null;
  } catch {
    return null;
  }
}

async function osm(address: string): Promise<{ lat: number; lng: number; matched: string; exact: boolean } | null> {
  try {
    const res = await fetch(
      'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=' + encodeURIComponent(address),
      { headers: { 'User-Agent': 'DC Solar proposal tool (app.dcsolarkc.com)' }, signal: AbortSignal.timeout(15_000) },
    );
    if (!res.ok) return null;
    const hit = ((await res.json()) as { lat: string; lon: string; display_name?: string; type?: string; addresstype?: string }[])[0];
    if (!hit) return null;
    return {
      lat: Number(hit.lat),
      lng: Number(hit.lon),
      matched: hit.display_name ?? address,
      exact: hit.type === 'house' || hit.addresstype === 'building',
    };
  } catch {
    return null;
  }
}

if (import.meta.main) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'POST only');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return fail(500, 'not_configured', 'Server is missing its Supabase settings.');
  const admin = createClient(supabaseUrl, serviceKey);

  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: userData } = await admin.auth.getUser(jwt);
    const email = userData?.user?.email?.toLowerCase();
    if (!email) return fail(401, 'unauthorized', 'Not signed in.');
    const { data: employee } = await admin.from('employees').select('is_developer, role').ilike('email', email).maybeSingle();
    const emp = employee as { is_developer?: boolean; role?: string } | null;
    const role = emp?.is_developer ? 'owner' : emp?.role;
    if (!role || !ALLOWED_ROLES.has(role)) return fail(403, 'forbidden', 'Solar proposals are for administrators and sales.');

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.action === 'geocode') {
      const address = String(body.address ?? '').trim();
      if (address.length < 6) return fail(400, 'bad_request', 'Type the full street address first.');
      const c = await census(address);
      if (c) return json({ ok: true, lat: c.lat, lng: c.lng, approx: false, matched: c.matched, source: 'census' });
      const o = await osm(address);
      if (o) return json({ ok: true, lat: o.lat, lng: o.lng, approx: !o.exact, matched: o.matched, source: 'osm' });
      return fail(404, 'no_match', 'No match for that address. Check the spelling, or drop the pin on the map.');
    }

    const lat = num(body.lat);
    const lng = num(body.lng);
    const kw = num(body.system_capacity_kw);
    if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return fail(400, 'bad_request', 'The site needs a latitude and longitude (geocode the address first).');
    }
    if (kw === null || kw <= 0 || kw > 500_000) return fail(400, 'bad_request', 'System size (kW DC) must be above zero.');
    const tilt = num(body.tilt) ?? 10;
    const azimuth = num(body.azimuth) ?? 180;
    const arrayType = num(body.array_type) ?? 1;
    const moduleType = num(body.module_type) ?? 1;
    const losses = num(body.losses) ?? 14;
    if (![0, 1, 2, 3, 4].includes(arrayType)) return fail(400, 'bad_request', 'array_type is 0–4 (PVWatts).');
    if (![0, 1, 2].includes(moduleType)) return fail(400, 'bad_request', 'module_type is 0–2 (PVWatts).');
    if (losses < -5 || losses > 99) return fail(400, 'bad_request', 'losses is a percent between -5 and 99.');

    let arrays: ArrayIn[] = [{ share: 1, tilt, azimuth }];
    if (Array.isArray(body.arrays) && body.arrays.length) {
      const parsed = (body.arrays as Record<string, unknown>[])
        .map((a) => ({ share: num(a.share) ?? 0, tilt: num(a.tilt) ?? tilt, azimuth: num(a.azimuth) ?? azimuth }))
        .filter((a) => a.share > 0);
      const total = parsed.reduce((s, a) => s + a.share, 0);
      if (!parsed.length || total <= 0) return fail(400, 'bad_request', 'arrays need a positive share each.');
      if (parsed.length > 8) return fail(400, 'bad_request', 'At most 8 arrays per request.');
      arrays = parsed.map((a) => ({ ...a, share: a.share / total }));
    }

    const key = Deno.env.get('NREL_API_KEY')?.trim() || 'DEMO_KEY';
    let results: PvwattsOut[];
    try {
      results = await Promise.all(
        arrays.map((a) =>
          pvwatts({ key, lat, lng, kw: kw * a.share, tilt: a.tilt, azimuth: a.azimuth, arrayType, moduleType, losses }),
        ),
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const rate = /rate|OVER_RATE_LIMIT|429/i.test(message);
      return fail(502, rate ? 'rate_limited' : 'pvwatts_failed', rate
        ? 'PVWatts is rate-limiting this key (DEMO_KEY is shared). Try again later or set NREL_API_KEY.'
        : message);
    }

    const ac_monthly = Array.from({ length: 12 }, (_, m) => results.reduce((s, r) => s + (r.ac_monthly[m] ?? 0), 0));
    const ac_annual = ac_monthly.reduce((a, b) => a + b, 0);
    // Weighted irradiance (kWh/m²/day) across arrays.
    const solrad_monthly = Array.from({ length: 12 }, (_, m) =>
      results.reduce((s, r, i) => s + (r.solrad_monthly[m] ?? 0) * arrays[i].share, 0),
    );
    const solrad_annual = results.reduce((s, r, i) => s + r.solrad_annual * arrays[i].share, 0);

    return json({
      ok: true,
      source: 'pvwatts',
      ac_monthly: ac_monthly.map((v) => Math.round(v * 10) / 10),
      ac_annual: Math.round(ac_annual),
      solrad_monthly: solrad_monthly.map((v) => Math.round(v * 100) / 100),
      solrad_annual: Math.round(solrad_annual * 100) / 100,
      station: results[0]?.station ?? null,
      arrays: arrays.map((a, i) => ({ ...a, ac_annual: Math.round(results[i].ac_annual) })),
      assumptions: { system_capacity_kw: kw, array_type: arrayType, module_type: moduleType, losses, dataset: 'nsrdb' },
      demo_key: key === 'DEMO_KEY',
      warnings: results.flatMap((r) => r.warnings),
    });
  } catch (e) {
    return fail(500, 'error', e instanceof Error ? e.message : String(e));
  }
});
