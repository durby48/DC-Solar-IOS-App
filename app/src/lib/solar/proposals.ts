/**
 * Reads and writes for `public.solar_proposals` / `public.solar_equipment`
 * (2026-12-14). RLS decides who sees what: admins everything, the sales
 * manager every proposal, a rep their own (created, their lead, their
 * customer). See supabase/migrations/2026-12-14_solar_proposals.sql.
 */
import { DEFAULT_EXPORT_RATE, DEFAULT_RATE_PER_KWH, defaultPricingFor } from '@/lib/solar/finance';
import { nextProposalNumberFrom } from '@/lib/solar/numbering';
import { DEFAULT_ARRAY_TYPE, DEFAULT_LOSSES_PCT, DEFAULT_MODULE_TYPE } from '@/lib/solar/production';
import {
  PROPOSAL_STATUSES,
  type Design,
  type Equipment,
  type Pricing,
  type Production,
  type ProposalStatus,
  type RoofArea,
  type Site,
  type SolarProposal,
  type Usage,
} from '@/lib/solar/types';
import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';
const COLUMNS =
  'id, company, proposal_number, title, lead_id, customer_id, job_id, status, site, usage, design, production, pricing, notes, created_by, sent_at, created_at, updated_at';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const n = (v: unknown, d: number): number => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : (v as number);
  return typeof x === 'number' && Number.isFinite(x) ? x : d;
};
const nOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const twelve = (v: unknown): (number | null)[] => {
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: 12 }, (_, i) => nOrNull(a[i]));
};

export function newId(): string {
  return `ra_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function newRoofArea(partial: Partial<RoofArea> = {}, index = 0): RoofArea {
  return {
    id: newId(),
    name: `Roof ${index + 1}`,
    polygon: [],
    setback_m: 1.22,
    tilt: 10,
    azimuth: 180,
    racking: null,
    orientation: 'south',
    portrait: false,
    row_pitch_m: null,
    module_gap_m: 0.02,
    modules: [],
    footprint: null,
    module_count: 0,
    count_override: null,
    effective_azimuth: null,
    used_row_pitch_m: null,
    ...partial,
  };
}

export function normalizeSite(v: unknown): Site {
  const o = obj(v);
  return {
    address: s(o.address),
    lat: nOrNull(o.lat),
    lng: nOrNull(o.lng),
    geocode_approx: Boolean(o.geocode_approx),
    utility: s(o.utility, 'Evergy'),
    rate_per_kwh: n(o.rate_per_kwh, DEFAULT_RATE_PER_KWH),
    building_notes: s(o.building_notes ?? o.notes),
    customer_name: s(o.customer_name),
    customer_email: (o.customer_email as string | null) ?? null,
    customer_phone: (o.customer_phone as string | null) ?? null,
    segment: o.segment === 'residential' ? 'residential' : 'commercial',
    service_voltage: n(o.service_voltage, 240) === 208 ? 208 : 240,
  };
}

export function normalizeUsage(v: unknown): Usage {
  const o = obj(v);
  const input = o.input === 'bill' || o.input === 'average' || o.input === 'kwh' ? o.input : null;
  const monthly_kwh = twelve(o.monthly_kwh);
  const monthly_bill = twelve(o.monthly_bill);
  return {
    input: input ?? (monthly_kwh.some((x) => x) ? 'kwh' : monthly_bill.some((x) => x) ? 'bill' : 'average'),
    monthly_kwh,
    monthly_bill,
    avg_bill: nOrNull(o.avg_bill),
    annual_kwh: nOrNull(o.annual_kwh),
  };
}

function normalizeArea(v: unknown, i: number): RoofArea {
  const o = obj(v);
  const polygon = (Array.isArray(o.polygon) ? o.polygon : [])
    .map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [Number(obj(p).lat), Number(obj(p).lng)]))
    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])) as [number, number][];
  const modules = (Array.isArray(o.modules) ? o.modules : [])
    .map((m) => {
      const mo = obj(m);
      return { lat: Number(mo.lat), lng: Number(mo.lng), rotation: n(mo.rotation, n(o.azimuth, 180)) };
    })
    .filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng));
  const fp = obj(o.footprint);
  const count = nOrNull(o.module_count);
  return newRoofArea(
    {
      id: s(o.id) || newId(),
      name: s(o.name, `Roof ${i + 1}`),
      polygon,
      setback_m: n(o.setback_m, 1.22),
      tilt: n(o.tilt, 10),
      azimuth: n(o.azimuth, 180),
      racking: (o.racking as string | null) ?? null,
      orientation: o.orientation === 'east_west' ? 'east_west' : 'south',
      portrait: o.portrait === true || o.module_orientation === 'portrait',
      row_pitch_m: nOrNull(o.row_pitch_m),
      module_gap_m: n(o.module_gap_m, 0.02),
      modules,
      footprint: fp.along_m != null && fp.depth_m != null ? { along_m: Number(fp.along_m), depth_m: Number(fp.depth_m) } : null,
      module_count: count ?? modules.length,
      // A row written by SQL with a count and no drawing: that count is the design.
      count_override: nOrNull(o.count_override) ?? (count != null && !modules.length && !polygon.length ? count : null),
      effective_azimuth: nOrNull(o.effective_azimuth),
      used_row_pitch_m: nOrNull(o.used_row_pitch_m),
    },
    i,
  );
}

export function normalizeDesign(v: unknown): Design {
  const o = obj(v);
  const t = obj(o.totals);
  return {
    roof_areas: (Array.isArray(o.roof_areas) ? o.roof_areas : []).map(normalizeArea),
    module_id: (o.module_id as string | null) ?? null,
    inverter_id: (o.inverter_id as string | null) ?? null,
    racking_id: (o.racking_id as string | null) ?? null,
    monitoring_id: (o.monitoring_id as string | null) ?? null,
    losses_pct: n(o.losses_pct, DEFAULT_LOSSES_PCT),
    array_type: n(o.array_type, DEFAULT_ARRAY_TYPE),
    module_type: n(o.module_type, DEFAULT_MODULE_TYPE),
    totals: {
      module_count: n(t.module_count, 0),
      kw_dc: n(t.kw_dc, 0),
      kw_ac: n(t.kw_ac, 0),
      inverter_count: n(t.inverter_count, 0),
      branch_count: n(t.branch_count, 0),
      roof_area_m2: n(t.roof_area_m2, 0),
      array_area_m2: n(t.array_area_m2, 0),
    },
  };
}

export function normalizeProduction(v: unknown): Production {
  const o = obj(v);
  const monthly = Array.isArray(o.ac_monthly) && o.ac_monthly.length === 12 ? o.ac_monthly.map((x) => n(x, 0)) : [];
  return {
    source: o.source === 'pvwatts' || o.source === 'fallback' ? o.source : null,
    ac_monthly: monthly,
    ac_annual: n(o.ac_annual, monthly.reduce((a, b) => a + b, 0)),
    specific_yield: n(o.specific_yield, 0),
    solrad_monthly: Array.isArray(o.solrad_monthly) ? o.solrad_monthly.map((x) => n(x, 0)) : undefined,
    station: (o.station as Record<string, unknown> | null) ?? null,
    assumptions: obj(o.assumptions),
    fetched_at: (o.fetched_at as string | null) ?? null,
    note: (o.note as string | null) ?? null,
  };
}

export function normalizePricing(v: unknown, segment: 'commercial' | 'residential' = 'commercial'): Pricing {
  const o = obj(v);
  const d = defaultPricingFor(segment);
  const lines = (x: unknown) =>
    (Array.isArray(x) ? x : []).map((l) => ({ label: s(obj(l).label, 'Item'), amount: n(obj(l).amount, 0) }));
  return {
    price_per_watt: n(o.price_per_watt, d.price_per_watt),
    adders: lines(o.adders),
    discounts: lines(o.discounts),
    itc_enabled: typeof o.itc_enabled === 'boolean' ? o.itc_enabled : d.itc_enabled,
    itc_pct: n(o.itc_pct, d.itc_pct),
    macrs_enabled: typeof o.macrs_enabled === 'boolean' ? o.macrs_enabled : o.depreciation === 'macrs',
    bonus_enabled: typeof o.bonus_enabled === 'boolean' ? o.bonus_enabled : o.depreciation === 'bonus',
    tax_rate_pct: n(o.tax_rate_pct, d.tax_rate_pct),
    utility_escalation_pct: n(o.utility_escalation_pct, d.utility_escalation_pct),
    degradation_pct: n(o.degradation_pct, d.degradation_pct),
    export_rate: o.export_rate === null ? null : n(o.export_rate, DEFAULT_EXPORT_RATE),
    years: n(o.years, d.years),
    totals: obj(o.totals) as Record<string, number | null>,
  };
}

export function normalizeProposal(row: Obj): SolarProposal {
  const site = normalizeSite(row.site);
  return {
    id: s(row.id),
    company: s(row.company, COMPANY),
    proposal_number: s(row.proposal_number),
    title: s(row.title),
    lead_id: (row.lead_id as string | null) ?? null,
    customer_id: (row.customer_id as string | null) ?? null,
    job_id: (row.job_id as string | null) ?? null,
    status: PROPOSAL_STATUSES.includes(row.status as ProposalStatus) ? (row.status as ProposalStatus) : 'draft',
    site,
    usage: normalizeUsage(row.usage),
    design: normalizeDesign(row.design),
    production: normalizeProduction(row.production),
    pricing: normalizePricing(row.pricing, site.segment),
    notes: (row.notes as string | null) ?? null,
    created_by: (row.created_by as string | null) ?? null,
    sent_at: (row.sent_at as string | null) ?? null,
    created_at: s(row.created_at),
    updated_at: s(row.updated_at),
  };
}

export async function fetchEquipment(): Promise<Equipment[]> {
  const { data, error } = await supabase
    .from('solar_equipment')
    .select('id, kind, brand, model, specs, unit_cost, unit, active')
    .eq('company', COMPANY)
    .order('kind')
    .order('brand')
    .order('model');
  if (error || !data) return [];
  return (data as Obj[]).map((r) => ({
    id: s(r.id),
    kind: r.kind as Equipment['kind'],
    brand: s(r.brand),
    model: s(r.model),
    specs: obj(r.specs),
    unit_cost: nOrNull(r.unit_cost),
    unit: s(r.unit, 'each'),
    active: r.active !== false,
  }));
}

export interface ProposalListItem {
  id: string;
  proposal_number: string;
  title: string;
  status: ProposalStatus;
  lead_id: string | null;
  customer_id: string | null;
  customer_name: string;
  address: string;
  kw_dc: number;
  price: number | null;
  updated_at: string;
}

export async function fetchProposals(filter: { leadId?: string; customerId?: string } = {}): Promise<{ ok: true; rows: ProposalListItem[] } | { ok: false; message: string }> {
  let q = supabase
    .from('solar_proposals')
    .select('id, proposal_number, title, status, lead_id, customer_id, site, design, pricing, updated_at')
    .eq('company', COMPANY)
    .order('updated_at', { ascending: false })
    .limit(500);
  if (filter.leadId && filter.customerId) q = q.or(`lead_id.eq.${filter.leadId},customer_id.eq.${filter.customerId}`);
  else if (filter.leadId) q = q.eq('lead_id', filter.leadId);
  else if (filter.customerId) q = q.eq('customer_id', filter.customerId);
  const { data, error } = await q;
  if (error) return { ok: false, message: error.message };
  return {
    ok: true,
    rows: ((data ?? []) as Obj[]).map((r) => {
      const site = obj(r.site);
      const totals = obj(obj(r.design).totals);
      const ptotals = obj(obj(r.pricing).totals);
      return {
        id: s(r.id),
        proposal_number: s(r.proposal_number),
        title: s(r.title),
        status: (PROPOSAL_STATUSES.includes(r.status as ProposalStatus) ? r.status : 'draft') as ProposalStatus,
        lead_id: (r.lead_id as string | null) ?? null,
        customer_id: (r.customer_id as string | null) ?? null,
        customer_name: s(site.customer_name),
        address: s(site.address),
        kw_dc: n(totals.kw_dc, 0),
        price: nOrNull(ptotals.price),
        updated_at: s(r.updated_at),
      };
    }),
  };
}

export async function fetchProposal(id: string): Promise<SolarProposal | null> {
  const { data, error } = await supabase.from('solar_proposals').select(COLUMNS).eq('id', id).maybeSingle();
  if (error || !data) return null;
  return normalizeProposal(data as Obj);
}

async function existingNumbers(): Promise<string[]> {
  // Numbers are company-wide; a rep sees only theirs, so a collision is
  // possible — the unique key refuses it and we try the next number.
  const { data } = await supabase.from('solar_proposals').select('proposal_number').eq('company', COMPANY).limit(5000);
  return ((data ?? []) as { proposal_number: string }[]).map((r) => r.proposal_number);
}

export interface NewProposalSource {
  leadId?: string | null;
  customerId?: string | null;
  jobId?: string | null;
  name?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  email?: string | null;
  phone?: string | null;
  isCommercial?: boolean | null;
  businessName?: string | null;
}

export async function createProposal(src: NewProposalSource = {}): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const segment: 'commercial' | 'residential' = src.isCommercial === false ? 'residential' : 'commercial';
  const customerName = (src.businessName || src.name || '').trim();
  const site: Site = {
    address: (src.address ?? '').trim(),
    lat: src.lat ?? null,
    lng: src.lng ?? null,
    utility: 'Evergy',
    rate_per_kwh: DEFAULT_RATE_PER_KWH,
    building_notes: '',
    customer_name: customerName,
    customer_email: src.email ?? null,
    customer_phone: src.phone ?? null,
    segment,
    service_voltage: 240,
  };
  const design: Partial<Design> = {
    roof_areas: [],
    module_id: null,
    inverter_id: null,
    racking_id: null,
    monitoring_id: null,
    losses_pct: DEFAULT_LOSSES_PCT,
    array_type: DEFAULT_ARRAY_TYPE,
    module_type: DEFAULT_MODULE_TYPE,
  };
  const { data: auth } = await supabase.auth.getSession();
  const email = auth.session?.user?.email ?? null;
  const used = await existingNumbers();
  for (let attempt = 0; attempt < 6; attempt++) {
    const number = nextProposalNumberFrom(used);
    const { data, error } = await supabase
      .from('solar_proposals')
      .insert({
        company: COMPANY,
        proposal_number: number,
        title: customerName ? `${customerName} solar` : 'Solar proposal',
        lead_id: src.leadId ?? null,
        customer_id: src.customerId ?? null,
        job_id: src.jobId ?? null,
        status: 'draft',
        site,
        usage: { input: 'bill', monthly_kwh: Array(12).fill(null), monthly_bill: Array(12).fill(null), avg_bill: null, annual_kwh: null },
        design,
        production: {},
        pricing: defaultPricingFor(segment),
        created_by: email,
      })
      .select('id')
      .single();
    if (!error && data) return { ok: true, id: (data as { id: string }).id };
    if (error?.code === '23505') {
      used.push(number);
      continue;
    }
    return { ok: false, message: error?.message ?? 'Could not create the proposal.' };
  }
  return { ok: false, message: 'Could not find a free proposal number. Try again.' };
}

export async function saveProposal(
  id: string,
  patch: Partial<Pick<SolarProposal, 'title' | 'status' | 'site' | 'usage' | 'design' | 'production' | 'pricing' | 'notes' | 'sent_at' | 'job_id'>>,
): Promise<{ ok: true; updated_at: string } | { ok: false; message: string }> {
  const { data, error } = await supabase.from('solar_proposals').update(patch).eq('id', id).select('updated_at').maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!data) return { ok: false, message: 'Not saved: you may not have access to this proposal.' };
  return { ok: true, updated_at: (data as { updated_at: string }).updated_at };
}

export async function deleteProposal(id: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const { error, count } = await supabase.from('solar_proposals').delete({ count: 'exact' }).eq('id', id);
  if (error) return { ok: false, message: error.message };
  if (!count) return { ok: false, message: 'Not deleted: only an administrator or the author can delete it.' };
  return { ok: true };
}

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
};
