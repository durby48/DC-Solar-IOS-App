/**
 * Everything a proposal shows, derived from its stored jsonb in one place
 * (2026-12-14). Pure TS: the editor, the proposal HTML and any script read
 * the same numbers.
 */
import { DEFAULT_MODULE_MM, areaModuleCount } from '@/lib/solar/layout';
import { computeFinancials, financialTotals, NET_METERING_LIMIT_KW, NET_METERING_WARNING, type Financials } from '@/lib/solar/finance';
import { polygonAreaM2 } from '@/lib/solar/geo';
import { defaultSpecificYield, fallbackProduction, scaleProduction } from '@/lib/solar/production';
import { buildBom, monthlyUsageKwh, specNumber, systemSize, type BomLine, type SystemSize } from '@/lib/solar/sizing';
import { type Design, type DesignTotals, type Equipment, type SolarProposal } from '@/lib/solar/types';

export interface ProposalEquipment {
  module: Equipment | null;
  inverter: Equipment | null;
  racking: Equipment | null;
  monitoring: Equipment | null;
}

export interface Derived {
  equipment: ProposalEquipment;
  moduleCount: number;
  size: SystemSize;
  totals: DesignTotals;
  bom: BomLine[];
  usageMonthly: number[] | null;
  /** The stored estimate scaled to today's module count, else the offline table. */
  productionMonthly: number[];
  productionSource: 'pvwatts' | 'fallback' | 'none';
  /** True when modules changed since the stored estimate (it was scaled). */
  productionStale: boolean;
  financials: Financials;
  warnings: string[];
  /** Weighted module tilt (for the BOM area and production). */
  tilt: number;
}

export function pickEquipment(design: Design, catalogue: readonly Equipment[]): ProposalEquipment {
  const byId = (id: string | null) => (id ? catalogue.find((e) => e.id === id) ?? null : null);
  const first = (kind: Equipment['kind'], prefer: RegExp) =>
    catalogue.find((e) => e.kind === kind && e.active && prefer.test(e.model)) ??
    catalogue.find((e) => e.kind === kind && e.active) ??
    null;
  return {
    module: byId(design.module_id) ?? first('module', /440/),
    inverter: byId(design.inverter_id) ?? first('inverter', /DS3-L/i),
    racking: byId(design.racking_id) ?? first('racking', /RM10/i),
    monitoring: byId(design.monitoring_id) ?? first('monitoring', /ECU-C/i),
  };
}

export function moduleDims(module: Equipment | null): { length_mm: number; width_mm: number } {
  return {
    length_mm: specNumber(module, 'length_mm', DEFAULT_MODULE_MM.length_mm),
    width_mm: specNumber(module, 'width_mm', DEFAULT_MODULE_MM.width_mm),
  };
}

/** The racking's row gap (m) — only for south rows when the racking is a south rack. */
export function rackingRowGap(racking: Equipment | null, orientation: 'south' | 'east_west'): number | null {
  const gap = specNumber(racking, 'row_gap_mm', NaN);
  if (!Number.isFinite(gap)) return null;
  const rackOrientation = racking?.specs?.orientation === 'east_west' ? 'east_west' : 'south';
  return rackOrientation === orientation ? gap / 1000 : null;
}

export function deriveProposal(p: SolarProposal, catalogue: readonly Equipment[]): Derived {
  const equipment = pickEquipment(p.design, catalogue);
  const areas = p.design.roof_areas ?? [];
  const moduleCount = areas.reduce((s, a) => s + areaModuleCount(a), 0);
  const tilt = moduleCount > 0 ? areas.reduce((s, a) => s + a.tilt * areaModuleCount(a), 0) / moduleCount : areas[0]?.tilt ?? 10;
  const voltage = p.site.service_voltage ?? 240;
  const size = systemSize({ modules: moduleCount, module: equipment.module, inverter: equipment.inverter, tilt, serviceVoltage: voltage });
  const totals: DesignTotals = {
    module_count: size.modules,
    kw_dc: Math.round(size.kw_dc * 1000) / 1000,
    kw_ac: Math.round(size.kw_ac * 1000) / 1000,
    inverter_count: size.micros,
    branch_count: size.branches,
    roof_area_m2: Math.round(areas.reduce((s, a) => s + polygonAreaM2(a.polygon), 0) * 10) / 10,
    array_area_m2: Math.round(size.array_area_m2 * 10) / 10,
  };
  const bom = buildBom({ size, ...equipment, serviceVoltage: voltage });
  const usageMonthly = monthlyUsageKwh(p.usage, p.site.rate_per_kwh);

  let productionMonthly: number[];
  let productionSource: Derived['productionSource'];
  let productionStale = false;
  if (p.production?.ac_monthly?.length === 12 && p.production.source) {
    productionMonthly = scaleProduction(p.production, size.kw_dc);
    productionSource = p.production.source;
    const was = Number((p.production.assumptions as { system_capacity_kw?: number } | undefined)?.system_capacity_kw) || 0;
    productionStale = was > 0 && Math.abs(was - size.kw_dc) > 0.001;
  } else if (size.kw_dc > 0) {
    const ewModules = areas.filter((a) => a.orientation === 'east_west').reduce((s, a) => s + areaModuleCount(a), 0);
    productionMonthly = fallbackProduction(size.kw_dc, moduleCount ? ewModules / moduleCount : 0).ac_monthly;
    productionSource = 'fallback';
  } else {
    productionMonthly = Array(12).fill(0);
    productionSource = 'none';
  }

  const financials = computeFinancials({
    kwDc: size.kw_dc,
    productionMonthly,
    usageMonthly,
    ratePerKwh: p.site.rate_per_kwh,
    pricing: p.pricing,
  });

  const warnings: string[] = [];
  if (size.kw_dc > NET_METERING_LIMIT_KW) warnings.push(NET_METERING_WARNING);
  for (const eq of [equipment.module, equipment.inverter, equipment.racking, equipment.monitoring]) {
    if (eq?.specs?.verify === true) warnings.push(`${eq.brand} ${eq.model}: specs not yet checked against the datasheet.`);
  }
  if (productionStale) warnings.push('Modules changed since the production estimate; the estimate was scaled. Run it again before sending.');
  if (productionSource === 'fallback' && !p.production?.source) warnings.push('Production is from the offline Kansas City table until you run the estimate.');
  return { equipment, moduleCount, size, totals, bom, usageMonthly, productionMonthly, productionSource, productionStale, financials, warnings, tilt };
}

/** Totals to write back on save (design.totals, pricing.totals). */
export function storedTotals(d: Derived): { design: DesignTotals; pricing: Record<string, number | null> } {
  return { design: d.totals, pricing: financialTotals(d.financials) };
}

/** A system size (kW) to cover the usage at the KC yield; for the Usage tab's hint. */
export function suggestedKw(usageAnnualKwh: number, orientation: 'south' | 'east_west' = 'south'): number {
  const y = defaultSpecificYield(orientation);
  return usageAnnualKwh > 0 && y > 0 ? usageAnnualKwh / y : 0;
}
