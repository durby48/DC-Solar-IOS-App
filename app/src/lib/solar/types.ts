/**
 * Shapes of the solar proposal tool (2026-12-14). These mirror the jsonb
 * columns of `public.solar_proposals` (supabase/migrations/2026-12-14_solar_proposals.sql):
 * every field is optional on read because a row may have been written by SQL
 * or an older build; `normalize*` in proposals.ts fills the defaults.
 *
 * Pure types — no React, no Supabase.
 */

/** [lat, lng] in degrees (Leaflet's order). */
export type LatLng = [number, number];

export type ProposalStatus = 'draft' | 'sent' | 'accepted' | 'declined';
export const PROPOSAL_STATUSES: ProposalStatus[] = ['draft', 'sent', 'accepted', 'declined'];

export type ArrayOrientation = 'south' | 'east_west';

/** One module on the roof: its centre and the way it faces. */
export interface ModulePlacement {
  lat: number;
  lng: number;
  /** Facing azimuth of this module, degrees clockwise from north (180 = south). */
  rotation: number;
}

export interface RoofArea {
  id: string;
  name: string;
  /** Outline, open ring (first vertex not repeated). */
  polygon: LatLng[];
  /** Keep-out from the roof edge, metres (fire code / parapet). */
  setback_m: number;
  /** Module tilt, degrees from flat. */
  tilt: number;
  /** Wanted facing (south rows) or east face (east-west), degrees clockwise from north. */
  azimuth: number;
  /** solar_equipment id; null = the proposal's racking. */
  racking: string | null;
  orientation: ArrayOrientation;
  /** true = portrait, false = landscape (ballast racks are usually landscape). */
  portrait: boolean;
  /** Row-to-row (or pair-to-pair for east-west) pitch, metres; null = automatic. */
  row_pitch_m: number | null;
  /** Gap between modules along a row, metres. */
  module_gap_m: number;
  /** The auto-fill result. */
  modules: ModulePlacement[];
  /** Footprint of one placed module (plan view), for redrawing `modules`. */
  footprint?: { along_m: number; depth_m: number } | null;
  /** What the auto-fill produced. */
  module_count: number;
  /** A typed count that wins over the auto-fill (no drawing needed). */
  count_override: number | null;
  /** Facing the auto-fill actually used (rows follow the roof edge). */
  effective_azimuth?: number | null;
  /** Pitch the auto-fill used, metres. */
  used_row_pitch_m?: number | null;
}

export interface DesignTotals {
  module_count: number;
  kw_dc: number;
  kw_ac: number;
  inverter_count: number;
  branch_count: number;
  roof_area_m2: number;
  array_area_m2: number;
}

export interface Design {
  roof_areas: RoofArea[];
  module_id: string | null;
  inverter_id: string | null;
  racking_id: string | null;
  monitoring_id: string | null;
  /** PVWatts losses %, array_type, module_type. */
  losses_pct: number;
  array_type: number;
  module_type: number;
  totals: DesignTotals;
}

export interface Site {
  address: string;
  lat: number | null;
  lng: number | null;
  geocode_approx?: boolean;
  utility: string;
  rate_per_kwh: number;
  building_notes: string;
  customer_name: string;
  customer_email?: string | null;
  customer_phone?: string | null;
  /** 'commercial' | 'residential' — the proposal's wording. */
  segment: 'commercial' | 'residential';
  /** Service voltage: sets micros per branch (DS3-L 5 at 240 V, 4 at 208 V). */
  service_voltage: 208 | 240;
}

export type UsageInput = 'kwh' | 'bill' | 'average';

export interface Usage {
  input: UsageInput;
  /** 12 values Jan..Dec; null = not entered. */
  monthly_kwh: (number | null)[];
  monthly_bill: (number | null)[];
  avg_bill: number | null;
  annual_kwh: number | null;
}

export interface Production {
  source: 'pvwatts' | 'fallback' | null;
  ac_monthly: number[];
  ac_annual: number;
  /** kWh per kWp per year. */
  specific_yield: number;
  solrad_monthly?: number[];
  station?: Record<string, unknown> | null;
  assumptions?: Record<string, unknown>;
  fetched_at?: string | null;
  note?: string | null;
}

export interface MoneyLine {
  label: string;
  amount: number;
}

export interface Pricing {
  price_per_watt: number;
  adders: MoneyLine[];
  discounts: MoneyLine[];
  itc_enabled: boolean;
  /** 0..100 */
  itc_pct: number;
  macrs_enabled: boolean;
  /** 100% bonus depreciation in year 1 instead of the MACRS schedule. */
  bonus_enabled: boolean;
  /** Owner's marginal tax rate for the MACRS benefit, 0..100. */
  tax_rate_pct: number;
  utility_escalation_pct: number;
  degradation_pct: number;
  /** $/kWh credited for exported (excess) kWh (avoided cost, default 0.03); null = the retail rate. */
  export_rate: number | null;
  years: number;
  totals?: Record<string, number | null>;
}

export interface Equipment {
  id: string;
  kind: 'module' | 'inverter' | 'racking' | 'monitoring' | 'other';
  brand: string;
  model: string;
  specs: Record<string, unknown>;
  unit_cost: number | null;
  unit: string;
  active: boolean;
}

export interface SolarProposal {
  id: string;
  company: string;
  proposal_number: string;
  title: string;
  lead_id: string | null;
  customer_id: string | null;
  job_id: string | null;
  status: ProposalStatus;
  site: Site;
  usage: Usage;
  design: Design;
  production: Production;
  pricing: Pricing;
  notes: string | null;
  created_by: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
