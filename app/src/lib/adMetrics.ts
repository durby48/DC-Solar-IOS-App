/**
 * Paid marketing dashboard data (2026-12-22, Devon + Ethan): ad spend,
 * impressions, clicks per platform / placement / campaign / day
 * (`ad_metrics_daily`, filled by the `ads-sync` edge function from the Meta
 * Marketing API, by a Google Ads script, by CSV or by hand), joined to the
 * CRM's leads for cost per lead and cost per customer.
 *
 * Who sees it: owners, operators and sales managers (RLS
 * `can_see_marketing`). Manual rows: owners/operators only.
 *
 * Bank fallback: Google Ads charges arrive as Chase alerts in
 * finance_entries ("GOOGLE *ADS…"). Until the Google Ads script sends real
 * numbers, those charges count as Google spend (no impressions). Only admins
 * can read finance_entries, so a sales manager simply does not get them.
 *
 * Never throws: every read returns what it could and an `errors` list.
 */

import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';

export type AdPlatform = 'meta' | 'google_ads' | 'linkedin' | 'tiktok' | 'nextdoor' | 'yelp' | 'other';

export const AD_PLATFORMS: AdPlatform[] = ['meta', 'google_ads', 'linkedin', 'tiktok', 'nextdoor', 'yelp', 'other'];

export const PLATFORM_LABEL: Record<AdPlatform, string> = {
  meta: 'Meta (Facebook + Instagram)',
  google_ads: 'Google Ads',
  linkedin: 'LinkedIn',
  tiktok: 'TikTok',
  nextdoor: 'Nextdoor',
  yelp: 'Yelp',
  other: 'Other',
};

/** Placement labels (Meta publisher_platform, Google network). '' = whole platform. */
export const PLACEMENT_LABEL: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  messenger: 'Messenger',
  audience_network: 'Audience Network',
  threads: 'Threads',
  search: 'Google Search',
  display: 'Google Display',
  youtube: 'YouTube',
  pmax: 'Performance Max',
  '': 'All placements',
};

export interface AdMetricRow {
  id: number;
  platform: AdPlatform;
  placement: string;
  accountId: string;
  campaignId: string;
  campaignName: string | null;
  day: string; // YYYY-MM-DD
  impressions: number;
  reach: number | null;
  clicks: number;
  linkClicks: number | null;
  spend: number;
  platformLeads: number | null;
  source: 'api' | 'script' | 'csv' | 'manual';
  note: string | null;
}

export interface AdConnection {
  platform: string;
  accountId: string;
  displayName: string | null;
  method: 'api' | 'script' | 'manual';
  status: 'pending' | 'ok' | 'error';
  lastSyncedAt: string | null;
  lastError: string | null;
  lastRows: number | null;
}

/** Where a CRM lead came from, for cost per lead. */
export type LeadChannel = 'meta' | 'google_ads' | 'linkedin' | 'website' | 'referral' | 'imported' | 'other';

export const CHANNEL_LABEL: Record<LeadChannel, string> = {
  meta: 'Meta ads',
  google_ads: 'Google Ads',
  linkedin: 'LinkedIn',
  website: 'Website (organic / unknown)',
  referral: 'Referral / direct',
  imported: 'Imported lists',
  other: 'Other',
};

/** The paid channels whose spend a lead is divided into. */
export const PAID_CHANNEL_OF: Partial<Record<AdPlatform, LeadChannel>> = {
  meta: 'meta',
  google_ads: 'google_ads',
  linkedin: 'linkedin',
};

export interface LeadAttribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  gclid?: string;
  fbclid?: string;
  landing_page?: string;
  referrer?: string;
}

export interface MarketingLead {
  id: string;
  createdAt: string;
  day: string; // Central day
  name: string | null;
  source: string | null;
  status: string | null;
  channel: LeadChannel;
  won: boolean;
  campaign: string | null;
}

export interface BankAdCharge {
  day: string;
  amount: number;
  platform: AdPlatform;
  description: string;
}

export interface MarketingData {
  from: string;
  to: string;
  rows: AdMetricRow[];
  connections: AdConnection[];
  leads: MarketingLead[];
  /** Ad charges seen on the bank (admins only). */
  bankCharges: BankAdCharge[];
  errors: string[];
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Calendar day in Kansas City for a timestamp. */
export function centralDay(ts: string): string {
  return new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

function nextDay(iso: string): string {
  return new Date(new Date(`${iso}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
}

const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/**
 * The channel a lead came from. Click ids and UTM tags (set by the website)
 * win; then the CRM source text; imported prospect lists are kept apart so
 * they never dilute cost per lead.
 */
export function leadChannel(source: string | null, attribution: LeadAttribution | null, importBatch: string | null): LeadChannel {
  const a = attribution ?? {};
  const us = lc(a.utm_source);
  const um = lc(a.utm_medium);
  if (a.fbclid || ['facebook', 'fb', 'instagram', 'ig', 'meta'].includes(us)) return 'meta';
  if (a.gclid || (us === 'google' && ['cpc', 'ppc', 'paid', 'paidsearch', 'pmax'].includes(um))) return 'google_ads';
  if (us === 'linkedin' || us === 'li') return 'linkedin';
  const s = lc(source);
  if (importBatch) return 'imported';
  if (s.startsWith('facebook marketplace')) return 'other';
  if (s.startsWith('facebook') || s.startsWith('instagram') || s.startsWith('meta')) return 'meta';
  if (s.startsWith('google ads') || s === 'google') return 'google_ads';
  if (s.startsWith('linkedin')) return 'linkedin';
  if (s.startsWith('website')) return 'website';
  if (s.includes('permit') || s.includes('contacts') || s.includes('list')) return 'imported';
  if (s.includes('referral') || s.includes('direct')) return 'referral';
  return 'other';
}

/** Bank description → platform, for ad charges on the Chase card. */
function bankPlatform(desc: string): AdPlatform | null {
  const d = desc.toUpperCase();
  if (d.includes('GOOGLE') && d.includes('ADS')) return 'google_ads';
  if (d.includes('FACEBK') || d.includes('FACEBOOK') || d.includes('META ADS') || d.includes('META PLATFORMS')) return 'meta';
  if (d.includes('LINKEDIN')) return 'linkedin';
  return null;
}

/** Load everything the dashboard needs for [from, to] (inclusive Central days). */
export async function fetchMarketingData(from: string, to: string): Promise<MarketingData> {
  const errors: string[] = [];
  const out: MarketingData = { from, to, rows: [], connections: [], leads: [], bankCharges: [], errors };
  try {
    const [rowsRes, connRes, leadsRes, bankRes] = await Promise.all([
      supabase
        .from('ad_metrics_daily')
        .select('id, platform, placement, account_id, campaign_id, campaign_name, day, impressions, reach, clicks, link_clicks, spend, platform_leads, source, note')
        .eq('company', COMPANY)
        .gte('day', from)
        .lte('day', to)
        .order('day', { ascending: true })
        .limit(5000),
      supabase.from('ad_connections').select('platform, account_id, display_name, method, status, last_synced_at, last_error, last_rows').eq('company', COMPANY),
      supabase
        .from('leads')
        .select('id, created_at, name, source, status, attribution, import_batch, converted_job_id, converted_customer_id')
        .eq('company', COMPANY)
        .is('removed_at', null)
        // A Central day runs 05:00/06:00 UTC to the next day's; widen, then filter by Central day.
        .gte('created_at', `${from}T00:00:00Z`)
        .lt('created_at', `${nextDay(to)}T07:00:00Z`)
        .limit(5000),
      supabase
        .from('finance_entries')
        .select('occurred_on, amount, description, extracted, status')
        .eq('company', COMPANY)
        .eq('type', 'expense')
        .gte('occurred_on', from)
        .lte('occurred_on', to)
        .or('description.ilike.%google%ads%,description.ilike.%facebk%,description.ilike.%facebook%,description.ilike.%linkedin%,extracted->>bank_desc.ilike.%google%ads%')
        .limit(1000),
    ]);

    if (rowsRes.error) errors.push(`Ad metrics: ${rowsRes.error.message}`);
    out.rows = ((rowsRes.data ?? []) as Record<string, unknown>[]).map((r) => ({
      id: num(r.id),
      platform: r.platform as AdPlatform,
      placement: (r.placement as string) ?? '',
      accountId: (r.account_id as string) ?? '',
      campaignId: (r.campaign_id as string) ?? '',
      campaignName: (r.campaign_name as string | null) ?? null,
      day: r.day as string,
      impressions: num(r.impressions),
      reach: numOrNull(r.reach),
      clicks: num(r.clicks),
      linkClicks: numOrNull(r.link_clicks),
      spend: num(r.spend),
      platformLeads: numOrNull(r.platform_leads),
      source: r.source as AdMetricRow['source'],
      note: (r.note as string | null) ?? null,
    }));

    if (connRes.error) errors.push(`Connections: ${connRes.error.message}`);
    out.connections = ((connRes.data ?? []) as Record<string, unknown>[]).map((c) => ({
      platform: c.platform as string,
      accountId: (c.account_id as string) ?? '',
      displayName: (c.display_name as string | null) ?? null,
      method: c.method as AdConnection['method'],
      status: c.status as AdConnection['status'],
      lastSyncedAt: (c.last_synced_at as string | null) ?? null,
      lastError: (c.last_error as string | null) ?? null,
      lastRows: numOrNull(c.last_rows),
    }));

    if (leadsRes.error) errors.push(`Leads: ${leadsRes.error.message}`);
    out.leads = ((leadsRes.data ?? []) as Record<string, unknown>[])
      .map((l) => {
        const createdAt = l.created_at as string;
        const attribution = (l.attribution as LeadAttribution | null) ?? null;
        const status = (l.status as string | null) ?? null;
        return {
          id: l.id as string,
          createdAt,
          day: centralDay(createdAt),
          name: (l.name as string | null) ?? null,
          source: (l.source as string | null) ?? null,
          status,
          channel: leadChannel((l.source as string | null) ?? null, attribution, (l.import_batch as string | null) ?? null),
          won: Boolean(l.converted_job_id || l.converted_customer_id) || lc(status) === 'won',
          campaign: attribution?.utm_campaign ?? null,
        };
      })
      .filter((l) => l.day >= from && l.day <= to);

    // finance_entries is admin-only: a refusal here is expected for sales managers.
    if (!bankRes.error) {
      for (const e of (bankRes.data ?? []) as Record<string, unknown>[]) {
        if (e.status === 'void') continue;
        const ext = (e.extracted as Record<string, unknown> | null) ?? {};
        const desc = `${(e.description as string) ?? ''} ${(ext.bank_desc as string) ?? ''}`;
        const platform = bankPlatform(desc);
        if (!platform) continue;
        out.bankCharges.push({ day: e.occurred_on as string, amount: num(e.amount), platform, description: desc.trim() });
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Aggregation (pure)
// ---------------------------------------------------------------------------

export interface MetricTotals {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  platformLeads: number;
  /** CRM leads attributed to these platforms. */
  crmLeads: number;
  /** Of those, converted to a job / customer. */
  won: number;
  /** Spend per 1,000 impressions. Null when there are no impressions. */
  cpm: number | null;
  /** Spend per click. */
  cpc: number | null;
  /** Clicks ÷ impressions, as a percent (3.9 = 3.9%). */
  ctr: number | null;
  /** Spend per CRM lead (platform leads when the CRM has none yet). */
  cpl: number | null;
  /** Spend per won customer. */
  costPerWon: number | null;
  /** Spend that came only from bank charges (no impressions known). */
  bankOnlySpend: number;
}

function finish(t: Omit<MetricTotals, 'cpm' | 'cpc' | 'ctr' | 'cpl' | 'costPerWon'>): MetricTotals {
  const leadsForCpl = t.crmLeads > 0 ? t.crmLeads : t.platformLeads;
  const metered = t.spend - t.bankOnlySpend; // spend that has impressions behind it
  return {
    ...t,
    cpm: t.impressions > 0 ? (metered / t.impressions) * 1000 : null,
    cpc: t.clicks > 0 ? metered / t.clicks : null,
    ctr: t.impressions > 0 ? (t.clicks / t.impressions) * 100 : null,
    cpl: leadsForCpl > 0 ? t.spend / leadsForCpl : null,
    costPerWon: t.won > 0 ? t.spend / t.won : null,
  };
}

const zero = () => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, platformLeads: 0, crmLeads: 0, won: 0, bankOnlySpend: 0 });

export interface PlatformSummary extends MetricTotals {
  platform: AdPlatform;
  /** Placement breakdown (Facebook vs Instagram, Search vs Display). */
  placements: (MetricTotals & { placement: string })[];
}

export interface CampaignSummary extends MetricTotals {
  platform: AdPlatform;
  campaignId: string;
  name: string;
  firstDay: string;
  lastDay: string;
}

export interface DayPoint {
  day: string;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  /** The same day split by platform (stacked bars). */
  byPlatform: Partial<Record<AdPlatform, { spend: number; impressions: number }>>;
}

function addToDay(dp: DayPoint, platform: AdPlatform, spend: number, impressions: number) {
  const cur = dp.byPlatform[platform] ?? { spend: 0, impressions: 0 };
  cur.spend += spend;
  cur.impressions += impressions;
  dp.byPlatform[platform] = cur;
}

export interface ChannelLeads {
  channel: LeadChannel;
  leads: number;
  won: number;
}

export interface MarketingSummary {
  totals: MetricTotals;
  byPlatform: PlatformSummary[];
  byCampaign: CampaignSummary[];
  daily: DayPoint[];
  leadsByChannel: ChannelLeads[];
  /** Bank ad charges NOT counted because API/script rows cover that platform + day. */
  bankChargesCovered: number;
}

/** Every day from `from` to `to`, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const end = new Date(`${to}T12:00:00Z`).getTime();
  for (let t = new Date(`${from}T12:00:00Z`).getTime(); t <= end; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * Summarize for the chosen platforms (null = all). Bank charges count as
 * spend only for a platform + day that has no metric rows (so a Google Ads
 * script, once running, replaces the bank figures automatically).
 */
export function summarizeMarketing(data: MarketingData, platforms: AdPlatform[] | null): MarketingSummary {
  const want = (p: AdPlatform) => !platforms || platforms.includes(p);
  const rows = data.rows.filter((r) => want(r.platform));
  const covered = new Set(data.rows.map((r) => `${r.platform}|${r.day}`));
  // A platform whose API or script is connected reports its real daily spend;
  // its bank charges are payments for that same spend (often days later), so
  // they never count on top (2026-12-22, Google Ads script connected).
  const connected = new Set(
    data.connections.filter((c) => c.status === 'ok' && (c.method === 'api' || c.method === 'script')).map((c) => c.platform),
  );
  const bank = data.bankCharges.filter((b) => want(b.platform));
  const bankUsed = bank.filter((b) => !connected.has(b.platform) && !covered.has(`${b.platform}|${b.day}`));
  const bankChargesCovered = bank.length - bankUsed.length;

  const paidChannels = new Set(
    (platforms ?? AD_PLATFORMS).map((p) => PAID_CHANNEL_OF[p]).filter((c): c is LeadChannel => Boolean(c)),
  );
  const paidLeads = data.leads.filter((l) => paidChannels.has(l.channel));

  const totals = zero();
  const plat = new Map<AdPlatform, ReturnType<typeof zero> & { placements: Map<string, ReturnType<typeof zero>> }>();
  const camp = new Map<string, ReturnType<typeof zero> & { platform: AdPlatform; campaignId: string; name: string; firstDay: string; lastDay: string }>();
  const daily = new Map<string, DayPoint>(daysBetween(data.from, data.to).map((d) => [d, { day: d, spend: 0, impressions: 0, clicks: 0, leads: 0, byPlatform: {} } as DayPoint]));

  const add = (t: ReturnType<typeof zero>, r: { spend: number; impressions: number; reach: number; clicks: number; linkClicks: number; platformLeads: number; bankOnly: number }) => {
    t.spend += r.spend;
    t.impressions += r.impressions;
    t.reach += r.reach;
    t.clicks += r.clicks;
    t.linkClicks += r.linkClicks;
    t.platformLeads += r.platformLeads;
    t.bankOnlySpend += r.bankOnly;
  };
  const platBucket = (p: AdPlatform) => {
    let b = plat.get(p);
    if (!b) {
      b = { ...zero(), placements: new Map() };
      plat.set(p, b);
    }
    return b;
  };

  for (const r of rows) {
    const v = {
      spend: r.spend,
      impressions: r.impressions,
      reach: r.reach ?? 0,
      clicks: r.clicks,
      linkClicks: r.linkClicks ?? 0,
      platformLeads: r.platformLeads ?? 0,
      bankOnly: 0,
    };
    add(totals, v);
    const pb = platBucket(r.platform);
    add(pb, v);
    const pl = pb.placements.get(r.placement) ?? zero();
    add(pl, v);
    pb.placements.set(r.placement, pl);
    const key = `${r.platform}|${r.campaignId || r.campaignName || '(no campaign)'}`;
    const cb = camp.get(key) ?? { ...zero(), platform: r.platform, campaignId: r.campaignId, name: r.campaignName || r.campaignId || '(no campaign)', firstDay: r.day, lastDay: r.day };
    add(cb, v);
    if (r.day < cb.firstDay) cb.firstDay = r.day;
    if (r.day > cb.lastDay) cb.lastDay = r.day;
    camp.set(key, cb);
    const dp = daily.get(r.day);
    if (dp) {
      dp.spend += r.spend;
      dp.impressions += r.impressions;
      dp.clicks += r.clicks;
      addToDay(dp, r.platform, r.spend, r.impressions);
    }
  }
  for (const b of bankUsed) {
    const v = { spend: b.amount, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, platformLeads: 0, bankOnly: b.amount };
    add(totals, v);
    const pb = platBucket(b.platform);
    add(pb, v);
    const pl = pb.placements.get('bank') ?? zero();
    add(pl, v);
    pb.placements.set('bank', pl);
    const dp = daily.get(b.day);
    if (dp) {
      dp.spend += b.amount;
      addToDay(dp, b.platform, b.amount, 0);
    }
  }

  // CRM leads: to the total, their platform, and (by utm_campaign name) their campaign.
  const platformOfChannel = (c: LeadChannel): AdPlatform | null =>
    (Object.entries(PAID_CHANNEL_OF).find(([, ch]) => ch === c)?.[0] as AdPlatform | undefined) ?? null;
  for (const l of paidLeads) {
    totals.crmLeads += 1;
    if (l.won) totals.won += 1;
    const p = platformOfChannel(l.channel);
    if (p) {
      const pb = platBucket(p);
      pb.crmLeads += 1;
      if (l.won) pb.won += 1;
    }
    if (l.campaign) {
      const c = [...camp.values()].find((x) => lc(x.name) === lc(l.campaign) || x.campaignId === l.campaign);
      if (c) {
        c.crmLeads += 1;
        if (l.won) c.won += 1;
      }
    }
    const dp = daily.get(l.day);
    if (dp) dp.leads += 1;
  }

  const channelCounts = new Map<LeadChannel, ChannelLeads>();
  for (const l of data.leads) {
    const c = channelCounts.get(l.channel) ?? { channel: l.channel, leads: 0, won: 0 };
    c.leads += 1;
    if (l.won) c.won += 1;
    channelCounts.set(l.channel, c);
  }

  return {
    totals: finish(totals),
    byPlatform: [...plat.entries()]
      .map(([platform, b]) => ({
        ...finish(b),
        platform,
        placements: [...b.placements.entries()]
          .map(([placement, t]) => ({ ...finish(t), placement }))
          .sort((x, y) => y.spend - x.spend),
      }))
      .sort((x, y) => y.spend - x.spend),
    byCampaign: [...camp.values()].map((c) => ({ ...finish(c), platform: c.platform, campaignId: c.campaignId, name: c.name, firstDay: c.firstDay, lastDay: c.lastDay })).sort((x, y) => y.spend - x.spend),
    daily: [...daily.values()],
    leadsByChannel: [...channelCounts.values()].sort((x, y) => y.leads - x.leads),
    bankChargesCovered,
  };
}

// ---------------------------------------------------------------------------
// Writes (owners / operators)
// ---------------------------------------------------------------------------

export interface ManualAdRow {
  platform: AdPlatform;
  placement?: string;
  campaignName?: string;
  day: string;
  spend: number;
  impressions?: number;
  clicks?: number;
  reach?: number;
  platformLeads?: number;
  note?: string;
}

export type WriteResult = { ok: true } | { ok: false; message: string };

/** Add or replace a hand-entered day (same platform + placement + campaign + day overwrites). */
export async function saveManualAdRow(row: ManualAdRow, email: string | null): Promise<WriteResult> {
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.day)) return { ok: false, message: 'Date must be YYYY-MM-DD.' };
    if (!(row.spend >= 0)) return { ok: false, message: 'Spend must be zero or more.' };
    const campaign = (row.campaignName ?? '').trim();
    const { error } = await supabase.from('ad_metrics_daily').upsert(
      {
        company: COMPANY,
        platform: row.platform,
        placement: row.placement ?? '',
        account_id: 'manual',
        campaign_id: campaign.toLowerCase(),
        campaign_name: campaign || null,
        day: row.day,
        spend: Math.round(row.spend * 100) / 100,
        impressions: Math.max(0, Math.round(row.impressions ?? 0)),
        clicks: Math.max(0, Math.round(row.clicks ?? 0)),
        reach: row.reach != null ? Math.max(0, Math.round(row.reach)) : null,
        platform_leads: row.platformLeads != null ? Math.max(0, Math.round(row.platformLeads)) : null,
        source: 'manual',
        note: row.note?.trim() || null,
        entered_by: email,
        synced_at: new Date().toISOString(),
      },
      { onConflict: 'company,platform,placement,account_id,campaign_id,day' },
    );
    return error ? { ok: false, message: error.message } : { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function deleteManualAdRow(id: number): Promise<WriteResult> {
  const { error } = await supabase.from('ad_metrics_daily').delete().eq('id', id).in('source', ['manual', 'csv']);
  return error ? { ok: false, message: error.message } : { ok: true };
}

/** Ask `ads-sync` to pull the platform APIs now (owners/operators). */
export async function requestAdSync(days = 30): Promise<{ ok: boolean; message: string }> {
  try {
    const { data, error } = await supabase.functions.invoke('ads-sync', { body: { action: 'sync', days } });
    if (error) return { ok: false, message: error.message };
    const d = data as { ok?: boolean; message?: string } | null;
    return { ok: Boolean(d?.ok), message: d?.message ?? 'Synced.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function money(n: number | null, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function count(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

export function pct(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n.toFixed(2)}%`;
}
