/**
 * System sizing and bill of materials (2026-12-14). Pure TS.
 *
 * Micro-inverter systems (APsystems DS3-L: two modules per micro; per 20 A
 * branch 5 micros at 240 V or 4 at 208 V — the site's service voltage picks;
 * one ECU per ~80 micros). Ballast and racking quantities are ESTIMATES for
 * the proposal; the racking maker's design tool (Unirac U-Builder, IronRidge
 * Design Assistant: wind, roof zones) sets the real block count.
 */
import { M2_TO_FT2 } from '@/lib/solar/geo';
import { type Equipment, type Usage } from '@/lib/solar/types';

export const LB_PER_BALLAST_BLOCK = 32;
export type ServiceVoltage = 208 | 240;
export const MICROS_PER_ECU = 80;

function num(v: unknown, fallback: number): number {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
}

export function specNumber(eq: Equipment | null | undefined, key: string, fallback: number): number {
  return num(eq?.specs?.[key], fallback);
}

/** Twelve monthly kWh from whatever the usage tab holds; null when there is nothing to go on. */
export function monthlyUsageKwh(usage: Usage, ratePerKwh: number): number[] | null {
  const fill = (vals: (number | null)[], toKwh: (v: number) => number): number[] | null => {
    const got = vals.map((v) => (v != null && Number.isFinite(v) && v > 0 ? toKwh(v) : null));
    const known = got.filter((v): v is number => v !== null);
    if (!known.length) return null;
    const avg = known.reduce((a, b) => a + b, 0) / known.length;
    return got.map((v) => v ?? avg);
  };
  if (usage.input === 'kwh') {
    const m = fill(usage.monthly_kwh ?? [], (v) => v);
    if (m) return m;
  }
  if (usage.input === 'bill' && ratePerKwh > 0) {
    const m = fill(usage.monthly_bill ?? [], (v) => v / ratePerKwh);
    if (m) return m;
  }
  if (usage.annual_kwh && usage.annual_kwh > 0) return Array(12).fill(usage.annual_kwh / 12);
  if (usage.avg_bill && usage.avg_bill > 0 && ratePerKwh > 0) return Array(12).fill(usage.avg_bill / ratePerKwh);
  // Any column that has numbers, whatever the input switch says.
  return fill(usage.monthly_kwh ?? [], (v) => v) ?? (ratePerKwh > 0 ? fill(usage.monthly_bill ?? [], (v) => v / ratePerKwh) : null);
}

export function annualUsageKwh(usage: Usage, ratePerKwh: number): number {
  const m = monthlyUsageKwh(usage, ratePerKwh);
  return m ? m.reduce((a, b) => a + b, 0) : 0;
}

/** kW DC to cover `offsetPct` of the usage at a specific yield (kWh/kWp/yr). */
export function targetKw(annualKwh: number, specificYield: number, offsetPct = 100): number {
  if (annualKwh <= 0 || specificYield <= 0) return 0;
  return (annualKwh * (offsetPct / 100)) / specificYield;
}

export function modulesForKw(kw: number, moduleWatts: number): number {
  if (kw <= 0 || moduleWatts <= 0) return 0;
  return Math.ceil((kw * 1000) / moduleWatts);
}

export function microCount(modules: number, modulesPerUnit: number): number {
  return modules > 0 ? Math.ceil(modules / Math.max(1, modulesPerUnit)) : 0;
}

export function branchCount(units: number, maxPerBranch: number): number {
  return units > 0 ? Math.ceil(units / Math.max(1, maxPerBranch)) : 0;
}

export function ecuCount(units: number): number {
  return units > 0 ? Math.ceil(units / MICROS_PER_ECU) : 0;
}

export interface SystemSize {
  modules: number;
  kw_dc: number;
  micros: number;
  branches: number;
  ecus: number;
  kw_ac: number;
  dc_ac_ratio: number | null;
  /** Plan area the modules cover (tilted footprint), m². */
  array_area_m2: number;
}

/** Micros per 20 A branch for the service voltage (DS3-L: 5 at 240 V, 4 at 208 V). */
export function unitsPerBranch(inverter: Equipment | null, voltage: ServiceVoltage = 240): number {
  const specific = specNumber(inverter, `max_units_per_20a_branch_${voltage}v`, NaN);
  if (Number.isFinite(specific) && specific > 0) return specific;
  const generic = specNumber(inverter, 'max_units_per_20a_branch', NaN);
  if (Number.isFinite(generic) && generic > 0) return generic;
  return voltage === 208 ? 4 : 5;
}

export function systemSize(params: {
  modules: number;
  module: Equipment | null;
  inverter: Equipment | null;
  tilt: number;
  serviceVoltage?: ServiceVoltage;
}): SystemSize {
  const watts = specNumber(params.module, 'watts', 440);
  const lengthM = specNumber(params.module, 'length_mm', 1762) / 1000;
  const widthM = specNumber(params.module, 'width_mm', 1134) / 1000;
  const perUnit = specNumber(params.inverter, 'modules_per_unit', 2);
  const maxVa = specNumber(params.inverter, 'max_ac_va', 768);
  const perBranch = unitsPerBranch(params.inverter, params.serviceVoltage ?? 240);
  const modules = Math.max(0, Math.round(params.modules));
  const micros = microCount(modules, perUnit);
  const kwDc = (modules * watts) / 1000;
  const kwAc = (micros * maxVa) / 1000;
  return {
    modules,
    kw_dc: kwDc,
    micros,
    branches: branchCount(micros, perBranch),
    ecus: ecuCount(micros),
    kw_ac: kwAc,
    dc_ac_ratio: kwAc > 0 ? kwDc / kwAc : null,
    array_area_m2: modules * lengthM * widthM * Math.cos((params.tilt * Math.PI) / 180),
  };
}

export interface BomLine {
  key: string;
  item: string;
  detail: string;
  qty: number;
  unit: string;
  unit_cost: number | null;
  /** An estimate to be confirmed (ballast, racking). */
  estimate: boolean;
}

function label(eq: Equipment | null, fallback: string): string {
  if (!eq) return fallback;
  return `${eq.brand} ${eq.model}`.trim();
}

/** Bill of materials for a micro-inverter ballast (or other racking) system. */
export function buildBom(params: {
  size: SystemSize;
  module: Equipment | null;
  inverter: Equipment | null;
  racking: Equipment | null;
  monitoring: Equipment | null;
  serviceVoltage?: ServiceVoltage;
}): BomLine[] {
  const { size, module, inverter, racking, monitoring } = params;
  const voltage = params.serviceVoltage ?? 240;
  if (size.modules <= 0) return [];
  const lines: BomLine[] = [
    {
      key: 'modules',
      item: label(module, 'Solar module'),
      detail: `${specNumber(module, 'watts', 440)} W`,
      qty: size.modules,
      unit: 'each',
      unit_cost: module?.unit_cost ?? null,
      estimate: false,
    },
    {
      key: 'micros',
      item: label(inverter, 'Microinverter'),
      detail: `${specNumber(inverter, 'modules_per_unit', 2)} modules per unit`,
      qty: size.micros,
      unit: 'each',
      unit_cost: inverter?.unit_cost ?? null,
      estimate: false,
    },
    {
      key: 'trunk',
      item: 'Y3 AC bus cable 12 AWG',
      detail: 'One drop per microinverter',
      qty: size.micros,
      unit: 'each',
      unit_cost: null,
      estimate: false,
    },
    {
      key: 'endcaps',
      item: 'AC bus end caps',
      detail: 'One per branch circuit',
      qty: size.branches,
      unit: 'each',
      unit_cost: null,
      estimate: false,
    },
    {
      key: 'branches',
      item: `20 A / ${voltage} V branch circuits`,
      detail: `Up to ${unitsPerBranch(inverter, voltage)} micros each at ${voltage} V`,
      qty: size.branches,
      unit: 'circuit',
      unit_cost: null,
      estimate: false,
    },
    {
      key: 'ecu',
      item: label(monitoring, 'Monitoring gateway'),
      detail: `One per ${MICROS_PER_ECU} micros`,
      qty: Math.max(1, size.ecus),
      unit: 'each',
      unit_cost: monitoring?.unit_cost ?? null,
      estimate: false,
    },
  ];
  if (racking) {
    lines.push({
      key: 'racking',
      item: `${label(racking, 'Racking')} kit`,
      detail: 'One module bay per module (estimate)',
      qty: size.modules,
      unit: 'bay',
      unit_cost: racking.unit_cost ?? null,
      estimate: true,
    });
    const psf = specNumber(racking, 'ballast_psf_typ', 0);
    const perBayMax = specNumber(racking, 'blocks_per_field_bay_max', 0);
    const blockLb = specNumber(racking, 'ballast_block_lb', LB_PER_BALLAST_BLOCK);
    if (psf > 0 || perBayMax > 0) {
      const areaFt2 = size.array_area_m2 * M2_TO_FT2;
      const blocks = psf > 0 ? Math.ceil((psf * areaFt2) / blockLb) : Math.ceil(size.modules * perBayMax);
      const ceiling = perBayMax > 0 ? Math.ceil(size.modules * perBayMax) : null;
      lines.push({
        key: 'ballast',
        item: 'Ballast blocks',
        detail:
          (psf > 0
            ? `≈ ${psf} psf × ${Math.round(areaFt2).toLocaleString('en-US')} ft² ÷ ${blockLb} lb`
            : `≈ ${perBayMax} per bay`) +
          (ceiling && psf > 0 ? `; up to ${ceiling.toLocaleString('en-US')} at ${perBayMax} per bay` : '') +
          ' (estimate)',
        qty: blocks,
        unit: 'block',
        unit_cost: null,
        estimate: true,
      });
    }
    const note = typeof racking.specs?.design_note === 'string' ? (racking.specs.design_note as string) : null;
    if (note) {
      lines.push({ key: 'racking_design', item: 'Racking engineering', detail: note, qty: 1, unit: 'report', unit_cost: null, estimate: true });
    }
  }
  return lines;
}

/** Added roof load of the array, psf (modules + typical ballast), for the summary. */
export function roofLoadPsf(module: Equipment | null, racking: Equipment | null): number | null {
  const kg = specNumber(module, 'weight_kg', 0);
  const area = (specNumber(module, 'length_mm', 0) / 1000) * (specNumber(module, 'width_mm', 0) / 1000);
  if (!kg || !area) return null;
  const modulePsf = (kg * 2.20462) / (area * M2_TO_FT2);
  return Math.round((modulePsf + specNumber(racking, 'ballast_psf_typ', 0)) * 10) / 10;
}
