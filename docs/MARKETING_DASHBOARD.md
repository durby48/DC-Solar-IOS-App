# Marketing dashboard (paid ads)

Status (2026-12-22): Meta live (API). Google Ads waits for the script below. LinkedIn and others: enter by hand in the app.

App: **CRM → Marketing** (`/marketing`). Owners, operators and sales managers can see it; only owners/operators can add rows or press Sync now.

## Where the numbers come from

| Platform | How | Refresh |
|---|---|---|
| Meta (Facebook, Instagram, Messenger, Audience Network) | `ads-sync` edge function → Meta Marketing API insights, per campaign × day × `publisher_platform` | every 3 h (last 3 days) + nightly (last 30 days), cron `ads-sync-3h` / `ads-sync-nightly` |
| Google Ads | Google Ads Script in the account POSTs daily campaign rows to `ads-sync` (`google_ingest`) | the script's own schedule (daily) |
| Google Ads, before the script | Chase "GOOGLE *ADS" charges in `finance_entries` count as spend with no impressions (admins only) | as the bank alerts arrive |
| LinkedIn, Nextdoor, Yelp, TikTok, anything else | Add spend by hand on the dashboard (`source = manual`) | by hand |

Leads: CRM `leads` in the period, channel from `leads.attribution` (UTM tags and gclid / fbclid saved by the website) first, then the lead's source text (`Facebook · …` = Meta). Imported prospect lists never count toward cost per lead. Won = the lead was converted to a job or customer.

Metrics: CPM = spend ÷ impressions × 1,000; CPC = spend ÷ clicks; CTR = clicks ÷ impressions; cost per lead = spend ÷ CRM leads (the platform's own lead count when the CRM has none yet); cost per customer = spend ÷ won.

## Tables (migration `2026-12-22c_ad_metrics.sql`)
- `ad_metrics_daily` — one row per platform + placement + account + campaign + day. Unique key on those. `source` api / script / csv / manual. RLS: read `can_see_marketing()` (admin or sales manager); app writes only manual/csv rows, admins only.
- `ad_connections` — last sync, status and error per platform account.
- `ad_sync_ticks` — cron inserts a row; a trigger POSTs its id to `ads-sync`; the function claims it once (< 1 h old). No secret in SQL.
- `leads.attribution` jsonb.

## Function `ads-sync` (verify_jwt OFF; checks each caller itself)
- `{ tickId }` — cron.
- `{ action: 'sync', days }` — owner/operator login ("Sync now").
- `{ action: 'google_ingest', accountId, accountName, rows: [{ day, campaignId, campaignName, network, impressions, clicks, cost, conversions }] }` — header `x-ads-ingest-key`.

Secrets: `META_ADS_TOKEN` (Meta system user token, same as in `80 Secrets/meta-leads.txt`), `META_AD_ACCOUNT_ID` (1808447266938639), `ADS_INGEST_KEY` (`80 Secrets/ads-ingest-key.txt`).

Deploy: `npx supabase functions deploy ads-sync --remote=kjamxfezsathrsbztiln --no-verify-jwt --use-api` (the CLI asks for confirmation).

## Google Ads script (one time, in Google Ads)
The ready-to-paste copy with the key filled in is `80 Secrets/google-ads-script.js` (never commit it). In Google Ads: **Tools → Bulk actions → Scripts → +**, paste, **Authorize**, **Preview** (the log should say `200 {"ok":true,…}`), save, set **Frequency: Daily**. The script body (key left out here):

```js
var ENDPOINT = 'https://kjamxfezsathrsbztiln.supabase.co/functions/v1/ads-sync';
var KEY = '<ADS_INGEST_KEY>';
function main() {
  var q = 'SELECT segments.date, campaign.id, campaign.name, segments.ad_network_type, ' +
          'metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions ' +
          'FROM campaign WHERE segments.date DURING LAST_30_DAYS';
  var rows = [];
  var it = AdsApp.search(q);
  while (it.hasNext()) {
    var r = it.next();
    rows.push({
      day: r.segments.date, campaignId: String(r.campaign.id), campaignName: r.campaign.name,
      network: r.segments.adNetworkType, impressions: Number(r.metrics.impressions || 0),
      clicks: Number(r.metrics.clicks || 0), cost: Number(r.metrics.costMicros || 0) / 1e6,
      conversions: Number(r.metrics.conversions || 0)
    });
  }
  if (!rows.length) { Logger.log('No rows in the last 30 days.'); return; }
  var acct = AdsApp.currentAccount();
  var res = UrlFetchApp.fetch(ENDPOINT, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-ads-ingest-key': KEY },
    payload: JSON.stringify({ action: 'google_ingest', accountId: acct.getCustomerId(), accountName: acct.getName(), rows: rows })
  });
  Logger.log(res.getResponseCode() + ' ' + res.getContentText());
}
```

## Later
- LinkedIn Marketing API needs LinkedIn's Advertising API approval for a developer app; until then, manual rows.
- Google Business Profile (organic views) lives in the older `marketing-sync` function (not deployed; see MARKETING_SETUP.md).
