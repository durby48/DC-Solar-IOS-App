/**
 * The customer-facing proposal as one HTML document (2026-12-14): the
 * in-app preview (an iframe on the web, a WebView on the phone) and the PDF
 * (the browser's print-to-PDF on the web, expo-print on the phone) render the
 * SAME string. DC Solar brand: Evergreen #1F4D36 and Dark Gold #94702C with
 * the truck-wrap sage-over-gold stripe, like the estimate PDFs
 * (lib/documents.ts buildDocumentHtml).
 */
import { LOGO_DATA_URI } from '../../assets/images/logo-base64';
import {
  COMPANY_EMAIL,
  COMPANY_LEGAL_NAME,
  COMPANY_LOCATION,
  COMPANY_NAME,
  COMPANY_PHONE,
  COMPANY_WEBSITE,
} from '@/lib/company';
import { type Derived } from '@/lib/solar/compute';
import { FINANCE_DISCLAIMER, formatMoney, ITC_DISCLAIMER } from '@/lib/solar/finance';
import { placementRects, areaModuleCount } from '@/lib/solar/layout';
import { satelliteFrame, svgPoints } from '@/lib/solar/satellite';
import { specNumber } from '@/lib/solar/sizing';
import { MONTHS, type Equipment, type LatLng, type SolarProposal } from '@/lib/solar/types';

const EVERGREEN = '#1F4D36';
const GOLD = '#94702C';
const SAGE = '#6E8F58';
const INK = '#1F2A24';
const MUTED = '#4A5550';
const LINE = '#E3D9C3';
const TINT = '#EEF2E8';

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const int = (n: number) => Math.round(n).toLocaleString('en-US');
const kw = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: n < 100 ? 2 : 1 });

function eqName(eq: Equipment | null, fallback: string): string {
  if (!eq) return fallback;
  const nice = typeof eq.specs?.name === 'string' ? ` (${eq.specs.name as string})` : '';
  return `${eq.brand} ${eq.model}${nice}`.trim();
}

/** The cover picture: satellite + roof outlines + modules. Empty string when there is nothing to show. */
export function siteImageHtml(p: SolarProposal, d: Derived, width = 1200, height = 640): string {
  const areas = p.design.roof_areas ?? [];
  const ring: LatLng[] = areas.flatMap((a) => a.polygon);
  const center: LatLng | null = p.site.lat != null && p.site.lng != null ? [p.site.lat, p.site.lng] : null;
  const frame = satelliteFrame({ points: ring, center, width, height, minSpanM: 70 });
  if (!frame) return '';
  const fallbackFp = { along_m: Math.max(specNumber(d.equipment.module, 'length_mm', 1762), specNumber(d.equipment.module, 'width_mm', 1134)) / 1000, depth_m: 1.1 };
  const outlines = areas
    .filter((a) => a.polygon.length >= 3)
    .map((a) => `<polygon points="${svgPoints(frame, a.polygon)}" fill="rgba(201,165,92,0.10)" stroke="#E0C27E" stroke-width="3" stroke-dasharray="10 6"/>`)
    .join('');
  const modules = areas
    .flatMap((a) => placementRects(a, fallbackFp))
    .map((r) => `<polygon points="${svgPoints(frame, r)}" fill="#13294B" fill-opacity="0.92" stroke="#9DBBDD" stroke-width="0.8"/>`)
    .join('');
  const pin =
    !ring.length && center
      ? (() => {
          const q = frame.project(center);
          return `<circle cx="${q.x}" cy="${q.y}" r="12" fill="#C9A55C" stroke="#fff" stroke-width="4"/>`;
        })()
      : '';
  return `<div class="sat" style="aspect-ratio:${width}/${height}">
    <img src="${esc(frame.url)}" alt="Satellite view of the site" />
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">${outlines}${modules}${pin}</svg>
  </div>`;
}

/** Monthly production vs usage as an SVG bar chart. */
export function monthlyChartSvg(production: readonly number[], usage: readonly number[] | null, width = 720, height = 260): string {
  const max = Math.max(1, ...production, ...(usage ?? []));
  const left = 56;
  const bottom = 28;
  const top = 12;
  const plotW = width - left - 8;
  const plotH = height - bottom - top;
  const slot = plotW / 12;
  const bw = usage ? slot * 0.36 : slot * 0.6;
  const ticks = 4;
  const step = niceStep(max / ticks);
  const yMax = step * Math.ceil(max / step);
  const y = (v: number) => top + plotH - (v / yMax) * plotH;
  let out = '';
  for (let i = 0; i <= Math.round(yMax / step); i++) {
    const v = i * step;
    out += `<line x1="${left}" x2="${width - 8}" y1="${y(v)}" y2="${y(v)}" stroke="${LINE}" stroke-width="1"/>`;
    out += `<text x="${left - 6}" y="${y(v) + 4}" text-anchor="end" font-size="10" fill="${MUTED}">${int(v)}</text>`;
  }
  for (let m = 0; m < 12; m++) {
    const x0 = left + m * slot + (slot - (usage ? bw * 2 + 3 : bw)) / 2;
    const pv = production[m] ?? 0;
    out += `<rect x="${x0}" y="${y(pv)}" width="${bw}" height="${Math.max(0, top + plotH - y(pv))}" fill="${EVERGREEN}" rx="2"/>`;
    if (usage) {
      const uv = usage[m] ?? 0;
      out += `<rect x="${x0 + bw + 3}" y="${y(uv)}" width="${bw}" height="${Math.max(0, top + plotH - y(uv))}" fill="${GOLD}" fill-opacity="0.75" rx="2"/>`;
    }
    out += `<text x="${left + m * slot + slot / 2}" y="${height - 10}" text-anchor="middle" font-size="10" fill="${MUTED}">${MONTHS[m]}</text>`;
  }
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

export function buildProposalHtml(p: SolarProposal, d: Derived, opts: { preparedBy?: string | null } = {}): string {
  const f = d.financials;
  const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const name = p.site.customer_name || p.title || 'Customer';
  const usageKnown = Boolean(d.usageMonthly);
  const m = d.equipment.module;
  const inv = d.equipment.inverter;
  const productionLabel =
    d.productionSource === 'pvwatts'
      ? 'Modelled with NREL PVWatts for this location'
      : 'Estimated from typical Kansas City solar production';

  const stats = [
    ['System size', `${kw(d.size.kw_dc)} kW DC`],
    ['Solar modules', int(d.size.modules)],
    ['Year-1 production', `${int(f.annual_production_kwh)} kWh`],
    usageKnown ? ['Energy offset', `${Math.round(f.offset_pct)}%`] : null,
    ['Year-1 savings', formatMoney(f.year1_savings)],
  ].filter(Boolean) as [string, string][];

  const equipmentRows = [
    ['Solar modules', eqName(m, 'Solar module'), `${int(d.size.modules)}`, m ? `${specNumber(m, 'watts', 0)} W each` : ''],
    ['Microinverters', eqName(inv, 'Microinverter'), `${int(d.size.micros)}`, inv ? `${specNumber(inv, 'modules_per_unit', 2)} modules per unit, ${kw(d.size.kw_ac)} kW AC total` : ''],
    ['Racking', eqName(d.equipment.racking, 'Roof racking'), '', d.equipment.racking ? `${specNumber(d.equipment.racking, 'tilt', d.tilt)}° tilt` : ''],
    ['Monitoring', eqName(d.equipment.monitoring, 'Monitoring gateway'), `${int(Math.max(1, d.size.ecus))}`, 'Production monitoring online'],
  ]
    .map((r) => `<tr><td class="b">${esc(r[0])}</td><td>${esc(r[1])}</td><td class="num">${esc(r[2])}</td><td class="muted">${esc(r[3])}</td></tr>`)
    .join('');

  const areaRows = (p.design.roof_areas ?? [])
    .map(
      (a) =>
        `<tr><td>${esc(a.name)}</td><td class="num">${int(areaModuleCount(a))}</td><td class="num">${esc(a.tilt)}°</td><td class="num">${esc(Math.round(a.effective_azimuth ?? a.azimuth))}°${a.orientation === 'east_west' ? ' / ' + esc(Math.round(((a.effective_azimuth ?? a.azimuth) + 180) % 360)) + '°' : ''}</td><td>${a.orientation === 'east_west' ? 'East-west' : 'South-facing rows'}</td></tr>`,
    )
    .join('');

  // Per-module wording (2026-12-15, Devon prices by the panel): "112 modules × $750 each
  // ($1.705/W)". The $/W shows three decimals when two would not multiply back to the total.
  const moduleWatts = specNumber(d.equipment.module, 'watts', 440);
  const ppw = Number(p.pricing.price_per_watt) || 0;
  const perModule = Math.round(ppw * moduleWatts * 100) / 100;
  const ppwText = Math.abs(ppw * 100 - Math.round(ppw * 100)) > 1e-6 ? `$${ppw.toFixed(3)}` : formatMoney(ppw, true);
  const priceRows: [string, string, string?][] = [
    [
      d.size.modules > 0
        ? `System price (${int(d.size.modules)} modules × ${formatMoney(perModule, perModule % 1 !== 0)} each, ${kw(d.size.kw_dc)} kW at ${ppwText}/W)`
        : `System price (${kw(d.size.kw_dc)} kW × ${ppwText}/W)`,
      formatMoney(f.base_price),
    ],
    ...(p.pricing.adders ?? []).filter((a) => a.amount).map((a) => [a.label, formatMoney(a.amount)] as [string, string]),
    ...(p.pricing.discounts ?? []).filter((a) => a.amount).map((a) => [a.label, `−${formatMoney(Math.abs(a.amount))}`] as [string, string]),
    ['Total investment', formatMoney(f.price), 'grand'],
  ];
  if (f.itc_amount > 0) priceRows.push([`Estimated federal tax credit (${p.pricing.itc_pct}%)*`, `−${formatMoney(f.itc_amount)}`]);
  if (f.macrs_total > 0) priceRows.push([`Estimated depreciation tax benefit (${p.pricing.bonus_enabled ? 'bonus' : 'MACRS 5-year'})*`, `−${formatMoney(f.macrs_total)}`]);
  if (f.itc_amount > 0 || f.macrs_total > 0) priceRows.push(['Estimated net cost after incentives', formatMoney(f.net_after_incentives), 'net']);

  const priceTable = priceRows
    .map(([l, v, cls]) => `<tr class="${cls ?? ''}"><td>${esc(l)}</td><td class="num">${esc(v)}</td></tr>`)
    .join('');

  const years = f.years
    .map(
      (y) =>
        `<tr><td class="num">${y.year}</td><td class="num">${int(y.production_kwh)}</td><td class="num">$${y.rate.toFixed(3)}</td><td class="num">${formatMoney(y.savings)}</td><td class="num">${y.incentives ? formatMoney(y.incentives) : ''}</td><td class="num ${y.cumulative < 0 ? 'neg' : ''}">${formatMoney(y.cumulative)}</td></tr>`,
    )
    .join('');

  const productWarranty = specNumber(m, 'warranty_product_yr', 0);
  const powerWarranty = specNumber(m, 'warranty_power_yr', 0);
  const powerText = typeof m?.specs?.warranty_power_text === 'string' ? (m.specs.warranty_power_text as string) : '';
  const invWarranty = specNumber(inv, 'warranty_yr', 0);
  const warranties = [
    ['Solar modules', productWarranty ? `${productWarranty}-year product warranty${powerWarranty ? `, ${powerWarranty}-year power warranty` : ''}${powerText ? ` (${powerText})` : ''} from the manufacturer` : 'Manufacturer product and power warranty (see datasheet)'],
    ['Microinverters', invWarranty ? `${invWarranty}-year manufacturer warranty` : 'Manufacturer warranty (see datasheet)'],
    ['Racking', 'Manufacturer warranty (see datasheet)'],
    ['Workmanship', `${COMPANY_NAME} workmanship warranty: ____ years`],
  ]
    .map((r) => `<tr><td class="b">${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`)
    .join('');

  const disclaimers = [
    FINANCE_DISCLAIMER,
    p.pricing.itc_enabled && p.pricing.itc_pct > 0 ? `* ${ITC_DISCLAIMER}` : null,
    d.size.kw_dc > 100
      ? 'Systems over 100 kW are not eligible for Missouri net metering; credit for energy sent to the grid, if any, follows the utility’s tariff.'
      : `Energy sent to the grid is assumed credited at ${formatMoney(p.pricing.export_rate ?? p.site.rate_per_kwh, true)}/kWh; the kWh used on site save the retail rate of ${formatMoney(p.site.rate_per_kwh, true)}/kWh.`,
    `Assumptions: utility rate rising ${p.pricing.utility_escalation_pct}% a year; module output declining ${p.pricing.degradation_pct}% a year; ${productionLabel.toLowerCase()}.`,
    'Final design, ballast and structural requirements are subject to site survey, engineering review, permits and utility interconnection approval.',
  ]
    .filter(Boolean)
    .map((t) => `<p>${esc(t)}</p>`)
    .join('');

  const sat = siteImageHtml(p, d);

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(p.proposal_number)} ${esc(name)} solar proposal</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif; color: ${INK}; background: #fff; font-size: 13px; line-height: 1.45; }
  .page { padding: 36px 40px; }
  .break { page-break-before: always; break-before: page; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; }
  .logo { width: 200px; height: auto; }
  .company { text-align: right; font-size: 11px; color: ${MUTED}; }
  .company .name { font-size: 14px; font-weight: 800; color: ${EVERGREEN}; }
  .stripe { height: 6px; background: linear-gradient(to bottom, ${SAGE} 0, ${SAGE} 50%, ${GOLD} 50%, ${GOLD} 100%); margin: 16px 0 20px; }
  h1 { font-size: 30px; color: ${EVERGREEN}; letter-spacing: 0.5px; }
  h2 { font-size: 15px; color: ${EVERGREEN}; text-transform: uppercase; letter-spacing: 1px; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 2px solid ${GOLD}; }
  .meta { color: ${MUTED}; margin-top: 4px; }
  .meta strong { color: ${INK}; }
  .prepared { margin-top: 14px; font-size: 15px; }
  .prepared .who { font-size: 20px; font-weight: 800; color: ${INK}; }
  .sat { position: relative; width: 100%; margin-top: 18px; border-radius: 8px; overflow: hidden; background: #2b2b2b; }
  .sat img, .sat svg { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .stats { display: flex; gap: 10px; margin-top: 16px; }
  .stat { flex: 1; background: ${EVERGREEN}; color: #FFFDF7; border-radius: 8px; padding: 10px 12px; }
  .stat .v { font-size: 19px; font-weight: 800; }
  .stat .l { font-size: 10px; text-transform: uppercase; letter-spacing: 0.8px; color: #D3E0CF; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: 0.8px; color: ${EVERGREEN}; background: ${TINT}; padding: 7px 9px; border-bottom: 2px solid ${GOLD}; }
  td { padding: 7px 9px; border-bottom: 1px solid ${LINE}; vertical-align: top; }
  td.num, th.num { text-align: right; white-space: nowrap; }
  td.b { font-weight: 700; }
  td.muted { color: ${MUTED}; font-size: 12px; }
  tr.grand td { background: ${EVERGREEN}; color: #FFFDF7; font-weight: 800; font-size: 15px; }
  tr.net td { background: #F3E7C9; font-weight: 800; }
  .neg { color: #9C3B2E; }
  .legend { display: flex; gap: 16px; font-size: 11px; color: ${MUTED}; margin: 4px 0 6px; }
  .sw { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
  .two { display: flex; gap: 24px; }
  .two > div { flex: 1; }
  .kv td:first-child { color: ${MUTED}; }
  .kv td:last-child { text-align: right; font-weight: 700; }
  .years td, .years th { padding: 4px 8px; font-size: 11px; }
  .note { font-size: 11px; color: ${MUTED}; margin-top: 6px; }
  .fine p { font-size: 10.5px; color: ${MUTED}; margin-top: 5px; }
  .sign { display: flex; gap: 36px; margin-top: 30px; }
  .sign > div { flex: 1; }
  .line { border-bottom: 1px solid ${INK}; height: 34px; }
  .cap { font-size: 10.5px; color: ${MUTED}; margin-top: 4px; }
  .footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid ${LINE}; text-align: center; color: ${MUTED}; font-size: 11px; font-weight: 600; }
  .notes { white-space: pre-wrap; }
</style>
</head>
<body>
<div class="page">
  <div class="top">
    <img class="logo" src="${LOGO_DATA_URI}" alt="${esc(COMPANY_NAME)}" />
    <div class="company">
      <div class="name">${esc(COMPANY_NAME)}</div>
      <div>${esc(COMPANY_LEGAL_NAME)}</div>
      <div>${esc(COMPANY_LOCATION)}</div>
      <div>${esc(COMPANY_PHONE)}</div>
      <div>${esc(COMPANY_EMAIL)}</div>
      <div>${esc(COMPANY_WEBSITE)}</div>
    </div>
  </div>
  <div class="stripe"></div>
  <h1>Solar Energy Proposal</h1>
  <div class="meta"><strong>${esc(p.proposal_number)}</strong> · ${esc(date)} · valid for 30 days</div>
  <div class="prepared">Prepared for<br/><span class="who">${esc(name)}</span><br/>${esc(p.site.address)}</div>
  ${opts.preparedBy ? `<div class="meta">Prepared by ${esc(opts.preparedBy)}, ${esc(COMPANY_NAME)}</div>` : ''}
  ${sat}
  <div class="stats">${stats.map(([l, v]) => `<div class="stat"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('')}</div>
</div>

<div class="page break">
  <h2>Your system</h2>
  <table>
    <thead><tr><th>Component</th><th>Equipment</th><th class="num">Qty</th><th>Detail</th></tr></thead>
    <tbody>${equipmentRows}</tbody>
  </table>
  ${areaRows ? `<h2>Array layout</h2><table><thead><tr><th>Roof area</th><th class="num">Modules</th><th class="num">Tilt</th><th class="num">Facing</th><th>Layout</th></tr></thead><tbody>${areaRows}</tbody></table>` : ''}

  <h2>Estimated production</h2>
  <div class="legend"><span><span class="sw" style="background:${EVERGREEN}"></span>Solar production (kWh)</span>${usageKnown ? `<span><span class="sw" style="background:${GOLD}"></span>Your usage (kWh)</span>` : ''}</div>
  ${monthlyChartSvg(f.monthly.production, usageKnown ? f.monthly.usage : null)}
  <div class="two" style="margin-top:8px">
    <div><table class="kv"><tbody>
      <tr><td>Year-1 production</td><td>${int(f.annual_production_kwh)} kWh</td></tr>
      ${usageKnown ? `<tr><td>Annual usage</td><td>${int(f.annual_usage_kwh)} kWh</td></tr><tr><td>Energy offset</td><td>${Math.round(f.offset_pct)}%</td></tr>` : ''}
    </tbody></table></div>
    <div><table class="kv"><tbody>
      <tr><td>Specific yield</td><td>${d.size.kw_dc > 0 ? int(f.annual_production_kwh / d.size.kw_dc) : '—'} kWh/kW</td></tr>
      <tr><td>Utility</td><td>${esc(p.site.utility || '—')}</td></tr>
      <tr><td>Current rate</td><td>${formatMoney(p.site.rate_per_kwh, true)}/kWh</td></tr>
    </tbody></table></div>
  </div>
  <div class="note">${esc(productionLabel)}.</div>
</div>

<div class="page break">
  <h2>Investment</h2>
  <table><tbody>${priceTable}</tbody></table>
  <h2>Savings</h2>
  <table class="kv"><tbody>
    <tr><td>Year-1 electric savings</td><td>${formatMoney(f.year1_savings)}</td></tr>
    <tr><td>${f.years.length}-year electric savings</td><td>${formatMoney(f.savings_total)}</td></tr>
    <tr><td>Simple payback</td><td>${f.payback_years != null ? `${f.payback_years} years` : 'beyond ' + f.years.length + ' years'}</td></tr>
    <tr><td>${f.years.length}-year net benefit</td><td>${formatMoney(f.net_benefit)}</td></tr>
  </tbody></table>
  <h2>${f.years.length}-year outlook</h2>
  <table class="years">
    <thead><tr><th class="num">Year</th><th class="num">Production kWh</th><th class="num">Rate $/kWh</th><th class="num">Savings</th><th class="num">Incentives</th><th class="num">Cumulative</th></tr></thead>
    <tbody>${years}</tbody>
  </table>
</div>

<div class="page break">
  <h2>Warranties</h2>
  <table><tbody>${warranties}</tbody></table>
  ${p.notes ? `<h2>Notes</h2><p class="notes">${esc(p.notes)}</p>` : ''}
  <h2>Terms</h2>
  <div class="fine">
    <p>This proposal is valid for 30 days from the date above. Pricing assumes the roof can carry the array and ballast as designed and is subject to a site survey, structural and ballast engineering, permits and utility interconnection approval; any change found there will be quoted before work starts.</p>
    <p>Payment schedule: ____% on signing, ____% on delivery of materials, balance on completion and utility permission to operate.</p>
    <p>${esc(COMPANY_LEGAL_NAME)} will install the system described above in a workmanlike manner and register the manufacturer warranties in the customer’s name.</p>
  </div>
  <div class="sign">
    <div><div class="line"></div><div class="cap">Customer signature</div><div class="line"></div><div class="cap">Printed name and title</div><div class="line"></div><div class="cap">Date</div></div>
    <div><div class="line"></div><div class="cap">${esc(COMPANY_NAME)} representative</div><div class="line"></div><div class="cap">Printed name</div><div class="line"></div><div class="cap">Date</div></div>
  </div>
  <h2>Important information</h2>
  <div class="fine">${disclaimers}</div>
  <div class="footer">${esc(COMPANY_NAME)} · ${esc(COMPANY_WEBSITE)} · ${esc(COMPANY_PHONE)}</div>
</div>
</body>
</html>`;
}
