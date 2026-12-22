/**
 * ads-sync — paid marketing numbers into `ad_metrics_daily` (2026-12-22).
 *
 * Sources
 *  - Meta Marketing API: ad account insights, one row per campaign × day ×
 *    publisher_platform (facebook / instagram / messenger / audience_network),
 *    spend, impressions, reach, clicks, link clicks, leads. Secret
 *    META_ADS_TOKEN (a system user token with ads_read or ads_management),
 *    optional META_AD_ACCOUNT_ID (default below).
 *  - Google Ads: a Google Ads Script inside the account POSTs daily campaign
 *    rows here (`google_ingest`) with header x-ads-ingest-key = ADS_INGEST_KEY.
 *    No developer token needed. Script text: docs/MARKETING_DASHBOARD.md.
 *
 * Who can call (verify_jwt OFF; checked here):
 *  - `{ tickId }` from the ad_sync_ticks trigger (cron): the row must exist,
 *    be unclaimed and < 1 h old; it is claimed once and ITS `days` run.
 *  - `{ action: 'sync', days }` with an owner/operator login (app "Sync now").
 *  - `{ action: 'google_ingest', … }` with the ingest key.
 */

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const GRAPH = 'https://graph.facebook.com/v23.0';
const DEFAULT_META_ACCOUNT = '1808447266938639';
const COMPANY = 'dc-solar';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-ads-ingest-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

function todayCentral(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

function addDays(iso: string, n: number): string {
  return new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

interface MetricRow {
  company: string;
  platform: string;
  placement: string;
  account_id: string;
  campaign_id: string;
  campaign_name: string | null;
  day: string;
  impressions: number;
  reach: number | null;
  clicks: number;
  link_clicks: number | null;
  spend: number;
  platform_leads: number | null;
  source: 'api' | 'script';
  synced_at: string;
}

async function upsertRows(admin: SupabaseClient, rows: MetricRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin
      .from('ad_metrics_daily')
      .upsert(rows.slice(i, i + 500), { onConflict: 'company,platform,placement,account_id,campaign_id,day' });
    if (error) throw new Error(`save: ${error.message}`);
  }
}

async function markConnection(
  admin: SupabaseClient,
  c: { platform: string; account_id: string; display_name?: string | null; method: 'api' | 'script'; ok: boolean; error?: string | null; rows?: number },
): Promise<void> {
  await admin.from('ad_connections').upsert(
    {
      company: COMPANY,
      platform: c.platform,
      account_id: c.account_id,
      display_name: c.display_name ?? null,
      method: c.method,
      status: c.ok ? 'ok' : 'error',
      last_synced_at: new Date().toISOString(),
      last_error: c.ok ? null : (c.error ?? 'unknown error').slice(0, 500),
      last_rows: c.rows ?? null,
    },
    { onConflict: 'company,platform,account_id' },
  );
}

// ------------------------------------------------------------------- Meta

const LEAD_ACTIONS = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead', 'leadgen_grouped'];

function metaLeads(actions: unknown): number | null {
  if (!Array.isArray(actions)) return null;
  const byType = new Map<string, number>();
  for (const a of actions as { action_type?: string; value?: string }[]) {
    if (a.action_type) byType.set(a.action_type, num(a.value));
  }
  // 'lead' is Meta's total of every lead type; fall back to the parts.
  if (byType.has('lead')) return byType.get('lead') ?? 0;
  let n = 0;
  let any = false;
  for (const t of LEAD_ACTIONS) {
    if (byType.has(t)) {
      n += byType.get(t) ?? 0;
      any = true;
    }
  }
  return any ? n : 0;
}

async function syncMeta(admin: SupabaseClient, days: number): Promise<{ ok: boolean; rows: number; message: string }> {
  const token = Deno.env.get('META_ADS_TOKEN') ?? Deno.env.get('META_SYSTEM_USER_TOKEN');
  const account = Deno.env.get('META_AD_ACCOUNT_ID') ?? DEFAULT_META_ACCOUNT;
  if (!token) return { ok: false, rows: 0, message: 'Meta is not connected (no META_ADS_TOKEN).' };
  const until = todayCentral();
  const since = addDays(until, -(days - 1));
  try {
    const acct = await fetch(`${GRAPH}/act_${account}?fields=name,currency&access_token=${encodeURIComponent(token)}`).then((r) => r.json());
    if (acct.error) throw new Error(acct.error.message ?? 'account read failed');

    const params = new URLSearchParams({
      level: 'campaign',
      time_increment: '1',
      breakdowns: 'publisher_platform',
      fields: 'campaign_id,campaign_name,spend,impressions,reach,clicks,inline_link_clicks,actions',
      time_range: JSON.stringify({ since, until }),
      limit: '500',
      access_token: token,
    });
    let url: string | null = `${GRAPH}/act_${account}/insights?${params}`;
    const rows: MetricRow[] = [];
    const now = new Date().toISOString();
    let pages = 0;
    while (url && pages < 50) {
      const page = await fetch(url).then((r) => r.json());
      if (page.error) throw new Error(page.error.message ?? 'insights read failed');
      for (const d of (page.data ?? []) as Record<string, unknown>[]) {
        rows.push({
          company: COMPANY,
          platform: 'meta',
          placement: String(d.publisher_platform ?? ''),
          account_id: account,
          campaign_id: String(d.campaign_id ?? ''),
          campaign_name: (d.campaign_name as string) ?? null,
          day: String(d.date_start),
          impressions: Math.round(num(d.impressions)),
          reach: d.reach != null ? Math.round(num(d.reach)) : null,
          clicks: Math.round(num(d.clicks)),
          link_clicks: d.inline_link_clicks != null ? Math.round(num(d.inline_link_clicks)) : null,
          spend: Math.round(num(d.spend) * 100) / 100,
          platform_leads: metaLeads(d.actions),
          source: 'api',
          synced_at: now,
        });
      }
      url = (page.paging?.next as string | undefined) ?? null;
      pages += 1;
    }
    await upsertRows(admin, rows);
    await markConnection(admin, { platform: 'meta', account_id: account, display_name: acct.name ?? null, method: 'api', ok: true, rows: rows.length });
    return { ok: true, rows: rows.length, message: `Meta: ${rows.length} rows for ${since} to ${until}.` };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await markConnection(admin, { platform: 'meta', account_id: account, method: 'api', ok: false, error: message });
    return { ok: false, rows: 0, message: `Meta: ${message}` };
  }
}

// ------------------------------------------------------------ Google Ads

const NETWORK: Record<string, string> = {
  SEARCH: 'search',
  SEARCH_PARTNERS: 'search',
  CONTENT: 'display',
  DISPLAY: 'display',
  YOUTUBE: 'youtube',
  YOUTUBE_SEARCH: 'youtube',
  YOUTUBE_WATCH: 'youtube',
  MIXED: 'pmax',
  PERFORMANCE_MAX: 'pmax',
};

async function googleIngest(admin: SupabaseClient, body: Record<string, unknown>): Promise<Response> {
  const account = String(body.accountId ?? '').replace(/[^0-9]/g, '').slice(0, 20);
  const input = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
  if (!account || input.length === 0 || input.length > 20000) return json(400, { ok: false, message: 'accountId and 1–20000 rows required.' });
  const now = new Date().toISOString();
  const rows: MetricRow[] = [];
  for (const r of input) {
    const day = String(r.day ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    rows.push({
      company: COMPANY,
      platform: 'google_ads',
      placement: NETWORK[String(r.network ?? '').toUpperCase()] ?? '',
      account_id: account,
      campaign_id: String(r.campaignId ?? '').slice(0, 40),
      campaign_name: r.campaignName ? String(r.campaignName).slice(0, 200) : null,
      day,
      impressions: Math.max(0, Math.round(num(r.impressions))),
      reach: null,
      clicks: Math.max(0, Math.round(num(r.clicks))),
      link_clicks: null,
      spend: Math.max(0, Math.round(num(r.cost) * 100) / 100),
      platform_leads: r.conversions != null ? Math.max(0, Math.round(num(r.conversions))) : null,
      source: 'script',
      synced_at: now,
    });
  }
  // Rows sharing a key (same campaign/day/network) are summed so the upsert sees one.
  const merged = new Map<string, MetricRow>();
  for (const r of rows) {
    const k = `${r.placement}|${r.campaign_id}|${r.day}`;
    const m = merged.get(k);
    if (!m) merged.set(k, { ...r });
    else {
      m.impressions += r.impressions;
      m.clicks += r.clicks;
      m.spend = Math.round((m.spend + r.spend) * 100) / 100;
      m.platform_leads = (m.platform_leads ?? 0) + (r.platform_leads ?? 0);
    }
  }
  try {
    await upsertRows(admin, [...merged.values()]);
    await markConnection(admin, { platform: 'google_ads', account_id: account, display_name: (body.accountName as string) ?? null, method: 'script', ok: true, rows: merged.size });
    return json(200, { ok: true, rows: merged.size });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await markConnection(admin, { platform: 'google_ads', account_id: account, method: 'script', ok: false, error: message });
    return json(500, { ok: false, message });
  }
}

// --------------------------------------------------------------- handler

async function runSync(admin: SupabaseClient, days: number) {
  const meta = await syncMeta(admin, days);
  return { ok: meta.ok, message: meta.message, meta };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { ok: false, message: 'POST only' });
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return json(500, { ok: false, message: 'not configured' });
  const admin = createClient(url, key);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // 1. Google Ads script.
  if (body.action === 'google_ingest') {
    const expected = Deno.env.get('ADS_INGEST_KEY');
    const given = req.headers.get('x-ads-ingest-key') ?? '';
    if (!expected || given.length !== expected.length || given !== expected) return json(401, { ok: false, message: 'bad ingest key' });
    return await googleIngest(admin, body);
  }

  // 2. Cron tick.
  if (typeof body.tickId === 'string' && /^[0-9a-f-]{36}$/i.test(body.tickId)) {
    const { data: tick } = await admin
      .from('ad_sync_ticks')
      .update({ claimed_at: new Date().toISOString() })
      .eq('id', body.tickId)
      .is('claimed_at', null)
      .gte('created_at', new Date(Date.now() - 3_600_000).toISOString())
      .select('id, days')
      .maybeSingle();
    if (!tick) return json(409, { ok: false, message: 'tick unknown, used or stale' });
    const result = await runSync(admin, Math.min(400, Math.max(1, num((tick as { days: number }).days) || 3)));
    await admin.from('ad_sync_ticks').update({ result }).eq('id', (tick as { id: string }).id);
    return json(200, result);
  }

  // 3. Admin "Sync now".
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData } = await admin.auth.getUser(jwt);
  const email = userData?.user?.email?.toLowerCase();
  if (!email) return json(401, { ok: false, message: 'Not signed in.' });
  const { data: emp } = await admin.from('employees').select('role, is_developer').eq('email', email).maybeSingle();
  const role = (emp as { role?: string; is_developer?: boolean } | null)?.is_developer ? 'owner' : (emp as { role?: string } | null)?.role;
  if (role !== 'owner' && role !== 'operator') return json(403, { ok: false, message: 'Only an administrator can sync.' });
  if (body.action !== 'sync') return json(400, { ok: false, message: 'Unknown action.' });
  const days = Math.min(400, Math.max(1, Math.round(num(body.days)) || 30));
  return json(200, await runSync(admin, days));
});
