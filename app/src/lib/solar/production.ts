/**
 * Production estimates (2026-12-14).
 *
 * `estimateProduction` calls the `solar-production` edge function (NREL
 * PVWatts v8 at developer.nlr.gov). NREL's shared DEMO_KEY allows only about
 * ten calls an hour, so the app calls it ONLY when someone presses "Estimate
 * production" and keeps the answer on the proposal row (production jsonb);
 * edits never re-call it. When the call fails the caller gets the offline
 * table below, scaled to the system, with the reason.
 *
 * The offline table IS PVWatts v8 output for Kansas City (tilt 10°, 14 %
 * losses), kWh per kW DC per month — south rows at azimuth 180, and an
 * east-west system with half the modules at 90° and half at 270°.
 */
import { supabase } from '@/lib/supabase';
import { type ArrayOrientation, type Production } from '@/lib/solar/types';

/** kWh per kW DC, Jan..Dec. PVWatts v8, Kansas City, tilt 10, losses 14 %, azimuth 180. Annual 1,365.4. */
export const KC_SOUTH_KWH_PER_KW = [73.2, 85.2, 104.5, 131.9, 148.8, 153.0, 154.8, 139.5, 124.6, 103.1, 79.2, 67.7];
/** Same, east-west (half at 90°, half at 270°). Annual 1,246.6. */
export const KC_EAST_WEST_KWH_PER_KW = [56.8, 71.2, 94.1, 124.7, 145.7, 151.8, 152.4, 133.6, 113.6, 88.3, 62.9, 51.5];

export const DEFAULT_LOSSES_PCT = 14;
/** PVWatts array_type 1 = fixed roof mount; 0 = fixed open rack. */
export const DEFAULT_ARRAY_TYPE = 1;
/** PVWatts module_type 1 = premium (N-type ~22 %). */
export const DEFAULT_MODULE_TYPE = 1;

export interface ProductionArray {
  /** Share of the system's kW (0..1). */
  share: number;
  tilt: number;
  azimuth: number;
}

export interface ProductionRequest {
  lat: number;
  lng: number;
  system_capacity_kw: number;
  tilt: number;
  azimuth: number;
  array_type: number;
  module_type: number;
  losses: number;
  arrays?: ProductionArray[];
}

/** One array per (tilt, azimuth) of the placed modules, shares by module count. */
export function arraysFromAreas(
  areas: { modules: number; tilt: number; azimuth: number; orientation: ArrayOrientation }[],
): ProductionArray[] {
  const groups = new Map<string, ProductionArray>();
  const total = areas.reduce((s, a) => s + Math.max(0, a.modules), 0);
  if (total <= 0) return [];
  const add = (share: number, tilt: number, azimuth: number) => {
    const az = Math.round(((azimuth % 360) + 360) % 360);
    const key = `${tilt}|${az}`;
    const g = groups.get(key);
    if (g) g.share += share;
    else groups.set(key, { share, tilt, azimuth: az });
  };
  for (const a of areas) {
    if (a.modules <= 0) continue;
    const share = a.modules / total;
    if (a.orientation === 'east_west') {
      add(share / 2, a.tilt, a.azimuth);
      add(share / 2, a.tilt, a.azimuth + 180);
    } else {
      add(share, a.tilt, a.azimuth);
    }
  }
  return [...groups.values()];
}

/** The offline estimate: the KC table scaled to the system, east-west share blended in. */
export function fallbackProduction(kwDc: number, eastWestShare = 0, note: string | null = null): Production {
  const ew = Math.max(0, Math.min(1, eastWestShare));
  const monthly = KC_SOUTH_KWH_PER_KW.map((s, m) => (s * (1 - ew) + KC_EAST_WEST_KWH_PER_KW[m] * ew) * kwDc);
  const annual = monthly.reduce((a, b) => a + b, 0);
  return {
    source: 'fallback',
    ac_monthly: monthly.map((v) => Math.round(v * 10) / 10),
    ac_annual: Math.round(annual),
    specific_yield: kwDc > 0 ? Math.round((annual / kwDc) * 10) / 10 : 0,
    assumptions: {
      table: 'PVWatts v8 Kansas City, tilt 10, losses 14%',
      east_west_share: ew,
      system_capacity_kw: kwDc,
    },
    fetched_at: new Date().toISOString(),
    note,
  };
}

/** Kansas City specific yield for sizing before any estimate exists. */
export function defaultSpecificYield(orientation: ArrayOrientation = 'south'): number {
  const t = orientation === 'east_west' ? KC_EAST_WEST_KWH_PER_KW : KC_SOUTH_KWH_PER_KW;
  return t.reduce((a, b) => a + b, 0);
}

async function functionErrorMessage(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: unknown })?.context as Response | undefined;
  try {
    if (ctx && typeof ctx.clone === 'function') {
      const body = (await ctx.clone().json()) as { error?: string };
      if (body?.error) return body.error;
    }
  } catch {
    // not JSON
  }
  return null;
}

export type ProductionResult =
  | { ok: true; production: Production }
  | { ok: false; message: string; fallback: Production };

export async function estimateProduction(req: ProductionRequest): Promise<ProductionResult> {
  const eastWestShare = (() => {
    if (!req.arrays?.length) return 0;
    // Shares facing within 45° of east or west count as east-west.
    return req.arrays
      .filter((a) => {
        const az = ((a.azimuth % 360) + 360) % 360;
        return Math.abs(az - 90) <= 45 || Math.abs(az - 270) <= 45;
      })
      .reduce((s, a) => s + a.share, 0);
  })();
  const fallback = (message: string): ProductionResult => ({
    ok: false,
    message,
    fallback: fallbackProduction(req.system_capacity_kw, eastWestShare, `Offline Kansas City table (${message})`),
  });
  try {
    const { data, error } = await supabase.functions.invoke('solar-production', { body: req });
    if (error) return fallback((await functionErrorMessage(error)) ?? error.message ?? 'The production service failed.');
    const d = data as {
      ok?: boolean;
      error?: string;
      ac_monthly?: number[];
      ac_annual?: number;
      solrad_monthly?: number[];
      station?: Record<string, unknown> | null;
      assumptions?: Record<string, unknown>;
      arrays?: unknown[];
      demo_key?: boolean;
    } | null;
    if (!d?.ok || !d.ac_monthly || d.ac_monthly.length !== 12) return fallback(d?.error ?? 'No monthly output.');
    const annual = d.ac_annual ?? d.ac_monthly.reduce((a, b) => a + b, 0);
    return {
      ok: true,
      production: {
        source: 'pvwatts',
        ac_monthly: d.ac_monthly,
        ac_annual: Math.round(annual),
        specific_yield: req.system_capacity_kw > 0 ? Math.round((annual / req.system_capacity_kw) * 10) / 10 : 0,
        solrad_monthly: d.solrad_monthly,
        station: d.station ?? null,
        assumptions: {
          ...(d.assumptions ?? {}),
          tilt: req.tilt,
          azimuth: req.azimuth,
          arrays: d.arrays ?? req.arrays ?? null,
          demo_key: d.demo_key ?? null,
        },
        fetched_at: new Date().toISOString(),
        note: null,
      },
    };
  } catch (e) {
    return fallback(e instanceof Error ? e.message : 'The production service failed.');
  }
}

/** Scale a stored estimate to a new system size (modules changed since the estimate). */
export function scaleProduction(p: Production, newKw: number): number[] {
  const oldKw = Number((p.assumptions as { system_capacity_kw?: number } | undefined)?.system_capacity_kw) || 0;
  if (!p.ac_monthly?.length) return Array(12).fill(0);
  if (oldKw <= 0 || newKw <= 0) return p.ac_monthly;
  return p.ac_monthly.map((v) => (v * newKw) / oldKw);
}

export async function geocodeAddress(address: string): Promise<{ ok: true; lat: number; lng: number; approx: boolean; matched: string } | { ok: false; message: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('solar-production', { body: { action: 'geocode', address } });
    if (error) return { ok: false, message: (await functionErrorMessage(error)) ?? error.message ?? 'Geocoding failed.' };
    const d = data as { ok?: boolean; lat?: number; lng?: number; approx?: boolean; matched?: string; error?: string } | null;
    if (!d?.ok || d.lat == null || d.lng == null) return { ok: false, message: d?.error ?? 'No match for that address.' };
    return { ok: true, lat: d.lat, lng: d.lng, approx: Boolean(d.approx), matched: d.matched ?? address };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Geocoding failed.' };
  }
}
