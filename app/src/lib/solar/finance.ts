/**
 * Proposal price and simple financials (2026-12-14). Pure TS.
 *
 * Price = W × $/W + adders − discounts. Savings are netted MONTH BY MONTH:
 * the kWh a month's production covers are worth the retail rate, the excess
 * is credited at `export_rate` (defaults to the retail rate). Year n: the
 * array has degraded (1 − d)^(n−1), the rate has escalated (1 + e)^(n−1).
 * Incentives are optional toggles and ESTIMATES (see FINANCE_DISCLAIMER):
 * the ITC lands in year 1; MACRS 5-year (half-year convention) on a basis
 * reduced by half the ITC, valued at the owner's tax rate (or all of that
 * basis in year 1 with bonus depreciation).
 *
 * EXCESS. Evergy credits exported kWh at avoided cost, not retail, so the
 * default export credit is $0.03/kWh (editable); Missouri net metering only
 * covers systems up to 100 kW (NET_METERING_LIMIT_KW, warn above it).
 */
import { type Pricing } from '@/lib/solar/types';

export const ITC_DISCLAIMER =
  'Eligible for a 30% federal ITC if placed in service by 12/31/2027 and equipment meets FEOC sourcing rules; ' +
  'depreciation benefits may apply. Consult your tax advisor.';
/** Missouri net metering covers systems up to this size. */
export const NET_METERING_LIMIT_KW = 100;
export const NET_METERING_WARNING =
  'Over 100 kW DC: Missouri net metering does not apply. Excess energy is credited at the utility\'s avoided cost, if at all; confirm the interconnection tariff with the utility.';
/** Default retail rate: EIA Missouri commercial average, Sep 2026. Use the customer's bills. */
export const DEFAULT_RATE_PER_KWH = 0.124;
export const DEFAULT_EXPORT_RATE = 0.03;
export const FINANCE_DISCLAIMER =
  'Production, savings and incentive figures are estimates based on modelled weather, current utility rates and the assumptions shown. ' +
  'Actual results vary with weather, shading, usage, utility tariffs and tax situation. Tax credits and depreciation are estimated, confirm with your tax advisor.';

/** MACRS 5-year GDS, half-year convention. */
export const MACRS_5YR = [0.2, 0.32, 0.192, 0.1152, 0.1152, 0.0576];

export const DEFAULT_PRICING: Pricing = {
  price_per_watt: 3.0,
  adders: [],
  discounts: [],
  itc_enabled: true,
  itc_pct: 30,
  macrs_enabled: false,
  bonus_enabled: false,
  tax_rate_pct: 21,
  utility_escalation_pct: 3,
  degradation_pct: 0.4,
  export_rate: 0.03,
  years: 25,
};

/** Residential: the 25D credit ended with 2025, so the ITC starts off. */
export function defaultPricingFor(segment: 'commercial' | 'residential'): Pricing {
  return segment === 'residential' ? { ...DEFAULT_PRICING, itc_enabled: false, itc_pct: 0 } : { ...DEFAULT_PRICING };
}

export interface YearRow {
  year: number;
  production_kwh: number;
  rate: number;
  savings: number;
  incentives: number;
  net_cash: number;
  cumulative: number;
}

export interface Financials {
  system_watts: number;
  base_price: number;
  adders_total: number;
  discounts_total: number;
  /** The contract price. */
  price: number;
  net_price_per_watt: number;
  itc_amount: number;
  macrs_total: number;
  net_after_incentives: number;
  annual_usage_kwh: number;
  annual_production_kwh: number;
  offset_pct: number;
  year1_savings: number;
  savings_total: number;
  payback_years: number | null;
  /** Total savings + incentives − price over the horizon. */
  net_benefit: number;
  years: YearRow[];
  monthly: { usage: number[]; production: number[] };
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** One year's bill savings for given monthly production / usage. */
export function savingsForYear(production: readonly number[], usage: readonly number[], rate: number, exportRate: number): number {
  let s = 0;
  for (let m = 0; m < 12; m++) {
    const p = production[m] ?? 0;
    const u = usage[m] ?? 0;
    s += Math.min(p, u) * rate + Math.max(p - u, 0) * exportRate;
  }
  return s;
}

export function computeFinancials(params: {
  kwDc: number;
  productionMonthly: readonly number[];
  usageMonthly: readonly number[] | null;
  ratePerKwh: number;
  pricing: Pricing;
}): Financials {
  const p = { ...DEFAULT_PRICING, ...params.pricing };
  const watts = Math.max(0, params.kwDc * 1000);
  const basePrice = watts * (Number(p.price_per_watt) || 0);
  const addersTotal = sum((p.adders ?? []).map((a) => Number(a.amount) || 0));
  const discountsTotal = sum((p.discounts ?? []).map((a) => Math.abs(Number(a.amount) || 0)));
  const price = Math.max(0, basePrice + addersTotal - discountsTotal);

  const production = Array.from({ length: 12 }, (_, m) => Math.max(0, Number(params.productionMonthly[m]) || 0));
  // No usage entered: treat production as fully self-used (savings at the retail rate).
  const usage = params.usageMonthly
    ? Array.from({ length: 12 }, (_, m) => Math.max(0, Number(params.usageMonthly![m]) || 0))
    : production.slice();
  const rate = Math.max(0, params.ratePerKwh || 0);
  const exportRate = p.export_rate != null && p.export_rate >= 0 ? p.export_rate : rate;
  const esc = (Number(p.utility_escalation_pct) || 0) / 100;
  const deg = (Number(p.degradation_pct) || 0) / 100;
  const horizon = Math.max(1, Math.min(40, Math.round(p.years || 25)));

  const itcPct = p.itc_enabled ? Math.max(0, Math.min(100, Number(p.itc_pct) || 0)) / 100 : 0;
  const itcAmount = price * itcPct;
  const taxRate = Math.max(0, Math.min(100, Number(p.tax_rate_pct) || 0)) / 100;
  const depBasis = p.macrs_enabled || p.bonus_enabled ? price * (1 - itcPct / 2) : 0;
  const macrs = p.bonus_enabled ? [depBasis * taxRate] : MACRS_5YR.map((r) => depBasis * r * taxRate);

  const years: YearRow[] = [];
  let cumulative = -price;
  let payback: number | null = null;
  for (let y = 1; y <= horizon; y++) {
    const factor = Math.pow(1 - deg, y - 1);
    const prodY = production.map((v) => v * factor);
    const rateY = rate * Math.pow(1 + esc, y - 1);
    const exportY = exportRate * Math.pow(1 + esc, y - 1);
    const savings = savingsForYear(prodY, usage, rateY, exportY);
    const incentives = (y === 1 ? itcAmount : 0) + (macrs[y - 1] ?? 0);
    const netCash = savings + incentives;
    const before = cumulative;
    cumulative += netCash;
    if (payback === null && price > 0 && cumulative >= 0 && netCash > 0) {
      payback = y - 1 + -before / netCash;
    }
    years.push({ year: y, production_kwh: sum(prodY), rate: rateY, savings, incentives, net_cash: netCash, cumulative });
  }

  const annualProduction = sum(production);
  const annualUsage = params.usageMonthly ? sum(usage) : 0;
  return {
    system_watts: watts,
    base_price: basePrice,
    adders_total: addersTotal,
    discounts_total: discountsTotal,
    price,
    net_price_per_watt: watts > 0 ? price / watts : 0,
    itc_amount: itcAmount,
    macrs_total: sum(macrs),
    net_after_incentives: price - itcAmount - sum(macrs),
    annual_usage_kwh: annualUsage,
    annual_production_kwh: annualProduction,
    offset_pct: annualUsage > 0 ? (annualProduction / annualUsage) * 100 : 0,
    year1_savings: years[0]?.savings ?? 0,
    savings_total: sum(years.map((r) => r.savings)),
    payback_years: payback === null ? null : Math.round(payback * 10) / 10,
    net_benefit: cumulative,
    years,
    monthly: { usage: params.usageMonthly ? usage : Array(12).fill(0), production },
  };
}

/** The numbers worth storing on the row (pricing.totals) for lists and SQL. */
export function financialTotals(f: Financials): Record<string, number | null> {
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    price: r(f.price),
    base_price: r(f.base_price),
    net_price_per_watt: r(f.net_price_per_watt),
    itc_amount: r(f.itc_amount),
    macrs_total: r(f.macrs_total),
    net_after_incentives: r(f.net_after_incentives),
    year1_savings: r(f.year1_savings),
    savings_total: r(f.savings_total),
    payback_years: f.payback_years,
    offset_pct: Math.round(f.offset_pct * 10) / 10,
    annual_production_kwh: Math.round(f.annual_production_kwh),
    annual_usage_kwh: Math.round(f.annual_usage_kwh),
  };
}

export function formatMoney(n: number, cents = false): string {
  return n.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  });
}

export function formatKwh(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} kWh`;
}
