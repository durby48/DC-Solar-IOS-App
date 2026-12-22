import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import {
  AnimatedPressable,
  AppText,
  Button,
  Card,
  Chip,
  ConfirmDeleteButton,
  EmptyState,
  Screen,
  SectionHeader,
  SkeletonList,
} from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import {
  AD_PLATFORMS,
  CHANNEL_LABEL,
  PLACEMENT_LABEL,
  PLATFORM_LABEL,
  count,
  deleteManualAdRow,
  fetchMarketingData,
  money,
  pct,
  requestAdSync,
  saveManualAdRow,
  summarizeMarketing,
  type AdPlatform,
  type DayPoint,
  type MarketingData,
  type MetricTotals,
} from '@/lib/adMetrics';
import { todayISO } from '@/lib/dates';
import { useRoleGate } from '@/lib/role';

/**
 * `/marketing` (2026-12-22, Devon + Ethan) — the paid marketing dashboard:
 * spend, impressions, reach, clicks, CTR, CPM, CPC, CRM leads, cost per lead
 * and cost per customer, by platform, placement (Facebook vs Instagram),
 * campaign and day. Data and math live in lib/adMetrics.ts; this screen only
 * picks the window and the platform and draws the result.
 *
 * Who: owners, operators and sales managers (RLS `can_see_marketing` decides
 * what loads; this screen only decides what to draw). Sync now and hand-entered
 * spend are owners/operators only (RLS refuses everyone else anyway).
 */

type PeriodKey = '7d' | '30d' | 'month' | '90d' | 'ytd' | 'all';
const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'month', label: 'This month' },
  { key: '90d', label: '90 days' },
  { key: 'ytd', label: 'Year to date' },
  { key: 'all', label: 'All' },
];
const ALL_START = '2026-06-01';

type FilterKey = 'all' | 'meta' | 'facebook' | 'instagram' | 'google' | 'linkedin' | 'other';
const FILTERS: { key: FilterKey; label: string; platforms: AdPlatform[] | null; placement?: string }[] = [
  { key: 'all', label: 'All', platforms: null },
  { key: 'meta', label: 'Meta', platforms: ['meta'] },
  { key: 'facebook', label: 'Facebook only', platforms: ['meta'], placement: 'facebook' },
  { key: 'instagram', label: 'Instagram only', platforms: ['meta'], placement: 'instagram' },
  { key: 'google', label: 'Google Ads', platforms: ['google_ads'] },
  { key: 'linkedin', label: 'LinkedIn', platforms: ['linkedin'] },
  { key: 'other', label: 'Other', platforms: ['tiktok', 'nextdoor', 'yelp', 'other'] },
];

function addDays(iso: string, n: number): string {
  return new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

function periodRange(key: PeriodKey, today: string): { from: string; to: string } {
  switch (key) {
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case '90d':
      return { from: addDays(today, -89), to: today };
    case 'ytd':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    default:
      return { from: ALL_START, to: today };
  }
}

/** "Dec 18" */
function shortDay(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function ago(ts: string | null): string {
  if (!ts) return 'never';
  const mins = Math.round((Date.now() - new Date(ts).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function placementLabel(p: string): string {
  if (p === 'bank') return 'Bank charges';
  return PLACEMENT_LABEL[p] ?? p;
}

/** One KPI tile that can say "—". */
function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <View style={styles.kpi}>
      <AppText variant="section" color={colors.textMuted} numberOfLines={1}>
        {label}
      </AppText>
      <AppText variant="numeric" color={colors.textPrimary} numberOfLines={1}>
        {value}
      </AppText>
      {hint ? (
        <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
          {hint}
        </AppText>
      ) : null}
    </View>
  );
}

/** A label: value pair inside a breakdown row. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <AppText variant="caption" color={colors.textMuted}>
        {label}
      </AppText>
      <AppText variant="bodyStrong" color={colors.textPrimary}>
        {value}
      </AppText>
    </View>
  );
}

/**
 * Platform colours (Devon, 2026-12-22): Meta green, Google gold, everything
 * else sage. FILL is for bars and stripes; TEXT is the readable twin (gold as
 * text is accentBrass, per the theme's contrast rules).
 */
const PLATFORM_FILL: Partial<Record<AdPlatform, string>> = { meta: colors.olive, google_ads: colors.gold };
const PLATFORM_TEXT: Partial<Record<AdPlatform, string>> = { meta: colors.olive, google_ads: colors.accentBrass };
const fillOf = (p: AdPlatform) => PLATFORM_FILL[p] ?? colors.sage;
const textOf = (p: AdPlatform) => PLATFORM_TEXT[p] ?? colors.sageDeep;
/** Stack order bottom → top. */
const STACK_ORDER: AdPlatform[] = ['meta', 'google_ads', 'linkedin', 'tiktok', 'nextdoor', 'yelp', 'other'];

/** Leads shown next to cost per lead: CRM leads, else the ads' own count (what CPL used). */
function leadsValue(t: MetricTotals): string {
  if (t.crmLeads > 0) return count(t.crmLeads);
  if (t.platformLeads > 0) return `${count(t.platformLeads)} (ad)`;
  return '0';
}

function metricStats(t: MetricTotals) {
  return (
    <View style={styles.statWrap}>
      <Stat label="Spend" value={money(t.spend)} />
      <Stat label="Impressions" value={count(t.impressions)} />
      <Stat label="CPM" value={money(t.cpm)} />
      <Stat label="Clicks" value={count(t.clicks)} />
      <Stat label="CTR" value={pct(t.ctr)} />
      <Stat label="Leads" value={leadsValue(t)} />
      <Stat label="Cost / lead" value={money(t.cpl)} />
    </View>
  );
}

export default function MarketingScreen() {
  const gate = useRoleGate();
  const role = gate.role;
  const canSee = Boolean(role && (role.isAdmin || role.isSalesManager));
  const isAdmin = Boolean(role?.isAdmin);

  const [periodKey, setPeriodKey] = useState<PeriodKey>('30d');
  const [filterKey, setFilterKey] = useState<FilterKey>('all');
  const [data, setData] = useState<MarketingData | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [openPlatforms, setOpenPlatforms] = useState<Set<string>>(new Set());
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Hand-entry form
  const [formOpen, setFormOpen] = useState(false);
  const [fPlatform, setFPlatform] = useState<AdPlatform>('linkedin');
  const [fDay, setFDay] = useState(todayISO());
  const [fCampaign, setFCampaign] = useState('');
  const [fSpend, setFSpend] = useState('');
  const [fImpr, setFImpr] = useState('');
  const [fClicks, setFClicks] = useState('');
  const [fLeads, setFLeads] = useState('');
  const [fNote, setFNote] = useState('');
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const range = useMemo(() => periodRange(periodKey, todayISO()), [periodKey]);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    if (!canSee) {
      setLoaded(true);
      return;
    }
    const seq = ++loadSeq.current;
    const next = await fetchMarketingData(range.from, range.to);
    if (seq !== loadSeq.current) return; // a newer period was picked meanwhile
    setData(next);
    setLoaded(true);
  }, [canSee, range.from, range.to]);

  useFocusEffect(
    useCallback(() => {
      if (gate.phase === 'ready') void load();
    }, [gate.phase, load]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const filter = FILTERS.find((f) => f.key === filterKey) ?? FILTERS[0];

  const summary = useMemo(() => {
    if (!data) return null;
    if (!filter.placement) return summarizeMarketing(data, filter.platforms);
    // Facebook / Instagram only: keep that placement's Meta rows. Meta bank
    // charges cannot be split by placement, so they are left out here.
    const scoped: MarketingData = {
      ...data,
      rows: data.rows.filter((r) => r.platform !== 'meta' || r.placement === filter.placement),
      bankCharges: data.bankCharges.filter((b) => b.platform !== 'meta'),
    };
    return summarizeMarketing(scoped, filter.platforms);
  }, [data, filter]);

  // Chart: daily bars, weekly once the window is longer than ~2 months.
  const chart = useMemo(() => {
    type Point = { key: string; label: string; spend: number; impressions: number; clicks: number; leads: number; byPlatform: DayPoint['byPlatform'] };
    if (!summary) return { points: [] as Point[], weekly: false };
    const days = summary.daily;
    if (days.length <= 62) {
      return { points: days.map((d): Point => ({ key: d.day, label: shortDay(d.day), ...d })), weekly: false };
    }
    const points: Point[] = [];
    for (let i = 0; i < days.length; i += 7) {
      const wk = days.slice(i, i + 7);
      const byPlatform: DayPoint['byPlatform'] = {};
      for (const d of wk) {
        for (const [pl, v] of Object.entries(d.byPlatform) as [AdPlatform, { spend: number; impressions: number }][]) {
          const cur = byPlatform[pl] ?? { spend: 0, impressions: 0 };
          cur.spend += v.spend;
          cur.impressions += v.impressions;
          byPlatform[pl] = cur;
        }
      }
      points.push({
        key: wk[0].day,
        label: `Week of ${shortDay(wk[0].day)}`,
        spend: wk.reduce((s, d) => s + d.spend, 0),
        impressions: wk.reduce((s, d) => s + d.impressions, 0),
        clicks: wk.reduce((s, d) => s + d.clicks, 0),
        leads: wk.reduce((s, d) => s + d.leads, 0),
        byPlatform,
      });
    }
    return { points, weekly: true };
  }, [summary]);
  const maxSpend = Math.max(1, ...chart.points.map((p) => p.spend));
  const maxImpr = Math.max(1, ...chart.points.map((p) => p.impressions));
  const picked = chart.points.find((p) => p.key === pickedDay) ?? null;
  // Platforms that appear in the chart, for the legend (stack order).
  const chartPlatforms = STACK_ORDER.filter((pl) => chart.points.some((p) => (p.byPlatform[pl]?.spend ?? 0) > 0 || (p.byPlatform[pl]?.impressions ?? 0) > 0));

  const manualRows = useMemo(
    () => (data?.rows ?? []).filter((r) => r.source === 'manual' || r.source === 'csv').sort((a, b) => b.day.localeCompare(a.day)),
    [data],
  );

  const syncNow = async () => {
    setSyncing(true);
    setSyncMessage(null);
    const res = await requestAdSync(30);
    setSyncMessage(res.ok ? res.message || 'Synced.' : `Sync failed: ${res.message}`);
    setSyncing(false);
    await load();
  };

  const saveForm = async () => {
    const spend = Number(fSpend);
    if (!Number.isFinite(spend) || spend < 0 || fSpend.trim() === '') {
      setFormMessage('Enter the spend in dollars (0 or more).');
      return;
    }
    const opt = (s: string) => (s.trim() === '' ? undefined : Number(s));
    for (const [label, v] of [['Impressions', fImpr], ['Clicks', fClicks], ['Leads', fLeads]] as const) {
      if (v.trim() !== '' && !(Number(v) >= 0)) {
        setFormMessage(`${label} must be a number.`);
        return;
      }
    }
    setSaving(true);
    setFormMessage(null);
    const res = await saveManualAdRow(
      {
        platform: fPlatform,
        day: fDay.trim(),
        campaignName: fCampaign,
        spend,
        impressions: opt(fImpr),
        clicks: opt(fClicks),
        platformLeads: opt(fLeads),
        note: fNote,
      },
      role?.email ?? null,
    );
    setSaving(false);
    if (res.ok) {
      setFormMessage('Saved.');
      setFSpend('');
      setFImpr('');
      setFClicks('');
      setFLeads('');
      setFNote('');
      await load();
    } else {
      setFormMessage(res.message);
    }
  };

  const removeRow = async (id: number) => {
    setDeletingId(id);
    const res = await deleteManualAdRow(id);
    setDeletingId(null);
    if (!res.ok) setFormMessage(res.message);
    await load();
  };

  const togglePlatform = (p: string) =>
    setOpenPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const t = summary?.totals;
  const empty = Boolean(data && summary && data.rows.length === 0 && data.leads.length === 0 && data.bankCharges.length === 0);
  const metaConnected = (data?.connections ?? []).some((c) => c.platform === 'meta' && c.status === 'ok');

  const renderBody = () => (
    <>
        {/* Window + platform */}
        <Card tone="sunk" style={styles.gap}>
          <View style={styles.chipRow}>
            {PERIODS.map((p) => (
              <Chip key={p.key} label={p.label} selected={periodKey === p.key} tone="olive" onPress={() => { setPickedDay(null); setPeriodKey(p.key); }} />
            ))}
          </View>
          <View style={styles.chipRow}>
            {FILTERS.map((f) => (
              <Chip key={f.key} label={f.label} selected={filterKey === f.key} tone="ocean" onPress={() => setFilterKey(f.key)} />
            ))}
          </View>
          <AppText variant="caption" color={colors.textMuted}>
            {`${shortDay(range.from)} – ${shortDay(range.to)}, Central time`}
            {filter.placement ? ' · Leads cannot be split by placement, so cost per lead here uses all Meta leads.' : ''}
          </AppText>
        </Card>

        {data && data.errors.length > 0 ? (
          <Card tone="danger">
            <AppText variant="caption" color={colors.danger}>
              {data.errors.join(' · ')}
            </AppText>
          </Card>
        ) : null}

        {empty ? (
          <Card>
            <EmptyState
              icon="megaphone"
              title="No ad data in this window yet"
              body="Meta syncs every 3 hours. Google Ads shows here once its script runs; other platforms can be entered by hand below."
            />
          </Card>
        ) : null}

        {/* KPIs */}
        {t ? (
          <Card style={styles.gap}>
            <SectionHeader title="Results" icon="stats-chart" accent={hubColors.crm.fg} />
            <View style={styles.kpiGrid}>
              <Kpi label="Spend" value={money(t.spend)} />
              <Kpi label="Impressions" value={count(t.impressions)} />
              <Kpi label="Reach" value={t.reach > 0 ? count(t.reach) : '—'} hint="sum of daily reach" />
              <Kpi label="Clicks" value={count(t.clicks)} hint={t.linkClicks > 0 ? `${count(t.linkClicks)} link clicks` : undefined} />
              <Kpi label="CTR" value={pct(t.ctr)} />
              <Kpi label="CPM" value={money(t.cpm)} hint="per 1,000 impressions" />
              <Kpi label="CPC" value={money(t.cpc)} hint="per click" />
              <Kpi label="Leads (CRM)" value={count(t.crmLeads)} hint={t.platformLeads > 0 ? `${count(t.platformLeads)} reported by the ads` : undefined} />
              <Kpi label="Cost per lead" value={money(t.cpl)} />
              <Kpi label="Won" value={count(t.won)} hint="leads that became jobs" />
              <Kpi label="Cost per customer" value={money(t.costPerWon)} />
            </View>
            {t.bankOnlySpend > 0 ? (
              <AppText variant="caption" color={colors.textMuted}>
                {`Includes ${money(t.bankOnlySpend)} of Google Ads bank charges with no impression data yet (left out of CPM and CPC).`}
              </AppText>
            ) : null}
          </Card>
        ) : null}

        {/* Trend */}
        {chart.points.length > 0 ? (
          <Card style={styles.gap}>
            <SectionHeader title={chart.weekly ? 'Spend by week' : 'Spend by day'} icon="bar-chart" accent={hubColors.crm.fg} />
            {(['spend', 'impressions'] as const).map((metric) => {
              const max = metric === 'spend' ? maxSpend : maxImpr;
              return (
                <View key={metric} style={styles.chartBlock}>
                  <View style={styles.chartHead}>
                    <AppText variant="caption" color={colors.textSecondary}>
                      {metric === 'spend' ? 'Spend' : 'Impressions'}
                    </AppText>
                    <AppText variant="caption" color={colors.textMuted}>
                      {metric === 'spend' ? `top ${money(max, 0)}` : `top ${count(max)}`}
                    </AppText>
                  </View>
                  <View style={[styles.chart, metric === 'impressions' && styles.chartShort]}>
                    {chart.points.map((p) => {
                      const on = p.key === pickedDay;
                      const total = metric === 'spend' ? p.spend : p.impressions;
                      return (
                        <AnimatedPressable
                          key={p.key}
                          onPress={() => setPickedDay(on ? null : p.key)}
                          accessibilityRole="button"
                          accessibilityLabel={`${p.label}: ${money(p.spend)} spend, ${count(p.impressions)} impressions`}
                          style={[styles.barSlot, on && styles.barSlotOn]}>
                          {total > 0 ? (
                            <View style={[styles.barStack, { height: `${Math.max(3, (total / max) * 100)}%` }]}>
                              {[...STACK_ORDER].reverse().map((pl) => {
                                const v = p.byPlatform[pl]?.[metric] ?? 0;
                                return v > 0 ? <View key={pl} style={{ flex: v, backgroundColor: fillOf(pl) }} /> : null;
                              })}
                            </View>
                          ) : null}
                        </AnimatedPressable>
                      );
                    })}
                  </View>
                </View>
              );
            })}
            <View style={styles.legendRow}>
              {chartPlatforms.map((pl) => (
                <View key={pl} style={styles.legendItem}>
                  <View style={[styles.legendSwatch, { backgroundColor: fillOf(pl) }]} />
                  <AppText variant="caption" color={colors.textMuted}>
                    {PLATFORM_LABEL[pl].replace(' (Facebook + Instagram)', '')}
                  </AppText>
                </View>
              ))}
              <AppText variant="caption" color={colors.textMuted} style={styles.flexEnd}>
                {chart.weekly ? 'Tap a week' : 'Tap a day'}
              </AppText>
            </View>
            {picked ? (
              <View style={styles.box}>
                <AppText variant="bodyStrong">{picked.label}</AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  {`Spend ${money(picked.spend)} · ${count(picked.impressions)} impressions · ${count(picked.clicks)} clicks · ${count(picked.leads)} leads`}
                </AppText>
                {STACK_ORDER.filter((pl) => picked.byPlatform[pl]).map((pl) => (
                  <AppText key={pl} variant="caption" color={textOf(pl)}>
                    {`${PLATFORM_LABEL[pl].replace(' (Facebook + Instagram)', '')}: ${money(picked.byPlatform[pl]?.spend ?? 0)} · ${count(picked.byPlatform[pl]?.impressions ?? 0)} impressions`}
                  </AppText>
                ))}
              </View>
            ) : null}
          </Card>
        ) : null}

        {/* By platform */}
        {summary && summary.byPlatform.length > 0 ? (
          <Card style={styles.gap}>
            <SectionHeader title="By platform" icon="apps" accent={hubColors.crm.fg} />
            {summary.byPlatform.map((p) => {
              const open = openPlatforms.has(p.platform);
              return (
                <View key={p.platform} style={[styles.box, styles.platformEdge, { borderLeftColor: fillOf(p.platform) }]}>
                  <AnimatedPressable onPress={() => togglePlatform(p.platform)} accessibilityRole="button" style={styles.rowHead}>
                    <AppText variant="bodyStrong" color={textOf(p.platform)} style={styles.flex}>
                      {PLATFORM_LABEL[p.platform]}
                    </AppText>
                    {p.placements.length > 1 || p.placements[0]?.placement ? (
                      <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
                    ) : null}
                  </AnimatedPressable>
                  {metricStats(p)}
                  {open
                    ? p.placements.map((pl) => (
                        <View key={pl.placement} style={styles.subBox}>
                          <AppText variant="caption" color={colors.textSecondary}>
                            {placementLabel(pl.placement)}
                          </AppText>
                          <View style={styles.statWrap}>
                            <Stat label="Spend" value={money(pl.spend)} />
                            <Stat label="Impressions" value={count(pl.impressions)} />
                            <Stat label="CPM" value={money(pl.cpm)} />
                            <Stat label="Clicks" value={count(pl.clicks)} />
                            <Stat label="CTR" value={pct(pl.ctr)} />
                          </View>
                        </View>
                      ))
                    : null}
                </View>
              );
            })}
          </Card>
        ) : null}

        {/* By campaign */}
        {summary && summary.byCampaign.length > 0 ? (
          <Card style={styles.gap}>
            <SectionHeader title="By campaign" icon="flag" accent={hubColors.crm.fg} />
            {summary.byCampaign.map((c) => (
              <View key={`${c.platform}|${c.campaignId}|${c.name}`} style={[styles.box, styles.platformEdge, { borderLeftColor: fillOf(c.platform) }]}>
                <AppText variant="bodyStrong" numberOfLines={2}>
                  {c.name}
                </AppText>
                <AppText variant="caption" color={colors.textMuted}>
                  <AppText variant="caption" color={textOf(c.platform)} style={styles.platformTag}>
                    {PLATFORM_LABEL[c.platform].replace(' (Facebook + Instagram)', '')}
                  </AppText>
                  {` · ${shortDay(c.firstDay)} – ${shortDay(c.lastDay)}`}
                </AppText>
                <View style={styles.statWrap}>
                  <Stat label="Spend" value={money(c.spend)} />
                  <Stat label="Impressions" value={count(c.impressions)} />
                  <Stat label="Clicks" value={count(c.clicks)} />
                  <Stat label="CTR" value={pct(c.ctr)} />
                  <Stat label="CPM" value={money(c.cpm)} />
                  <Stat label="Ad leads" value={count(c.platformLeads)} />
                  <Stat label="CRM leads" value={count(c.crmLeads)} />
                  <Stat label="Cost / lead" value={money(c.cpl)} />
                </View>
              </View>
            ))}
          </Card>
        ) : null}

        {/* Leads by channel */}
        {summary && summary.leadsByChannel.length > 0 ? (
          <Card style={styles.gap}>
            <SectionHeader title="Leads by channel" icon="person-add" accent={hubColors.crm.fg} />
            {summary.leadsByChannel.map((c) => (
              <View key={c.channel} style={styles.lineRow}>
                <AppText variant="body" style={styles.flex}>
                  {CHANNEL_LABEL[c.channel]}
                </AppText>
                <AppText variant="bodyStrong">{`${count(c.leads)} leads`}</AppText>
                <AppText variant="caption" color={colors.textMuted} style={styles.wonCol}>
                  {`${count(c.won)} won`}
                </AppText>
              </View>
            ))}
            <AppText variant="caption" color={colors.textMuted}>
              Imported prospect lists are counted here but never in cost per lead. A lead counts toward an ad platform by its ad click tag, or a Facebook / Google source in the CRM.
            </AppText>
          </Card>
        ) : null}

        {/* Data sources */}
        <Card style={styles.gap}>
          <SectionHeader title="Data sources" icon="cloud-download" accent={hubColors.crm.fg} />
          {(data?.connections ?? []).map((c) => (
            <View key={`${c.platform}|${c.accountId}`} style={styles.box}>
              <View style={styles.rowHead}>
                <AppText variant="bodyStrong" style={styles.flex}>
                  {`${PLATFORM_LABEL[c.platform as AdPlatform] ?? c.platform}${c.displayName ? ` · ${c.displayName}` : ''}`}
                </AppText>
                <AppText variant="caption" color={c.status === 'error' ? colors.danger : c.status === 'ok' ? colors.olive : colors.textMuted}>
                  {c.status === 'ok' ? 'Connected' : c.status === 'error' ? 'Error' : 'Waiting'}
                </AppText>
              </View>
              <AppText variant="caption" color={colors.textMuted}>
                {`${c.method === 'api' ? 'API' : c.method === 'script' ? 'Script' : 'By hand'} · last sync ${ago(c.lastSyncedAt)}${c.lastRows != null ? ` · ${c.lastRows} rows` : ''}`}
              </AppText>
              {c.lastError ? (
                <AppText variant="caption" color={colors.danger}>
                  {c.lastError}
                </AppText>
              ) : null}
            </View>
          ))}
          <View style={styles.box}>
            <AppText variant="caption" color={colors.textSecondary}>
              {metaConnected
                ? 'Meta (Facebook + Instagram): connected through the Marketing API, updated automatically every 3 hours.'
                : 'Meta (Facebook + Instagram): pulled through the Marketing API every 3 hours once the first sync runs.'}
            </AppText>
            <AppText variant="caption" color={colors.textSecondary}>
              Google Ads: waiting for the Google Ads script. Until it runs, Google Ads charges on the bank count as spend (no impressions).
            </AppText>
            <AppText variant="caption" color={colors.textSecondary}>
              LinkedIn, Nextdoor and others: enter them by hand below.
            </AppText>
          </View>
          {isAdmin ? (
            <>
              <Button label={syncing ? 'Syncing…' : 'Sync now'} icon="refresh" variant="secondary" size="sm" loading={syncing} onPress={() => void syncNow()} />
              {syncMessage ? (
                <AppText variant="caption" color={syncMessage.startsWith('Sync failed') ? colors.danger : colors.textMuted}>
                  {syncMessage}
                </AppText>
              ) : null}
            </>
          ) : null}
        </Card>

        {/* Hand entry (owners / operators) */}
        {isAdmin ? (
          <Card style={styles.gap}>
            <SectionHeader
              title="Add spend by hand"
              icon="create"
              accent={hubColors.crm.fg}
              action={{ label: formOpen ? 'Close' : 'Open', onPress: () => setFormOpen((v) => !v) }}
            />
            {formOpen ? (
              <View style={styles.gap}>
                <View style={styles.chipRow}>
                  {AD_PLATFORMS.map((p) => (
                    <Chip key={p} label={PLATFORM_LABEL[p].replace(' (Facebook + Instagram)', '')} selected={fPlatform === p} tone="ocean" onPress={() => setFPlatform(p)} />
                  ))}
                </View>
                <Field label="Date (YYYY-MM-DD)" value={fDay} onChange={setFDay} />
                <Field label="Campaign" value={fCampaign} onChange={setFCampaign} placeholder="Optional" />
                <View style={styles.fieldRow}>
                  <Field label="Spend ($)" value={fSpend} onChange={setFSpend} numeric />
                  <Field label="Impressions" value={fImpr} onChange={setFImpr} numeric />
                </View>
                <View style={styles.fieldRow}>
                  <Field label="Clicks" value={fClicks} onChange={setFClicks} numeric />
                  <Field label="Leads (per the ad)" value={fLeads} onChange={setFLeads} numeric />
                </View>
                <Field label="Note" value={fNote} onChange={setFNote} placeholder="Optional" />
                <Button label="Save" icon="checkmark" loading={saving} onPress={() => void saveForm()} />
                {formMessage ? (
                  <AppText variant="caption" color={formMessage === 'Saved.' ? colors.olive : colors.danger}>
                    {formMessage}
                  </AppText>
                ) : null}
                <AppText variant="caption" color={colors.textMuted}>
                  The same platform, campaign and date replaces the earlier entry.
                </AppText>
              </View>
            ) : null}
            {manualRows.length > 0 ? (
              <View style={styles.gap}>
                <AppText variant="section" color={colors.textMuted}>
                  Entered by hand in this window
                </AppText>
                {manualRows.map((r) => (
                  <View key={r.id} style={styles.lineRow}>
                    <View style={styles.flex}>
                      <AppText variant="body" numberOfLines={1}>
                        {`${shortDay(r.day)} · ${PLATFORM_LABEL[r.platform]}${r.campaignName ? ` · ${r.campaignName}` : ''}`}
                      </AppText>
                      <AppText variant="caption" color={colors.textMuted}>
                        {`${money(r.spend)} · ${count(r.impressions)} impressions · ${count(r.clicks)} clicks`}
                      </AppText>
                    </View>
                    <ConfirmDeleteButton label="Delete" busy={deletingId === r.id} onConfirm={() => void removeRow(r.id)} />
                  </View>
                ))}
              </View>
            ) : null}
          </Card>
        ) : null}
    </>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Marketing' }} />
      <Screen edges={[]} refreshing={refreshing} onRefresh={canSee ? onRefresh : undefined} contentContainerStyle={styles.content}>
        {gate.phase === 'loading' || (canSee && !loaded) ? (
          <SkeletonList count={4} height={110} />
        ) : !canSee ? (
          <Card>
            <EmptyState icon="megaphone" title="Marketing is for owners and sales managers." />
          </Card>
        ) : (
          renderBody()
        )}
      </Screen>
    </>
  );
}

/** Small labeled text input. */
function Field({
  label,
  value,
  onChange,
  numeric,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  numeric?: boolean;
  placeholder?: string;
}) {
  return (
    <View style={styles.field}>
      <AppText variant="section" color={colors.textMuted}>
        {label}
      </AppText>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        autoCapitalize="none"
        style={styles.input}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, padding: spacing.md },
  flex: { flex: 1 },
  flexEnd: { marginLeft: 'auto' },
  gap: { gap: spacing.sm },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kpi: {
    flexGrow: 1,
    flexBasis: 140,
    minWidth: 130,
    gap: 2,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceSunk,
  },
  stat: { minWidth: 82, gap: 0 },
  statWrap: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.xs },
  box: {
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceSunk,
  },
  subBox: {
    gap: 2,
    marginTop: spacing.xs,
    paddingTop: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  lineRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 2 },
  wonCol: { minWidth: 56, textAlign: 'right' },
  chart: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 140,
    gap: 2,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  chartShort: { height: 70 },
  chartBlock: { gap: 2, marginTop: spacing.xs },
  chartHead: { flexDirection: 'row', justifyContent: 'space-between' },
  barSlot: { flex: 1, height: '100%', justifyContent: 'flex-end', borderRadius: 3 },
  barSlotOn: { backgroundColor: colors.oliveTint },
  barStack: { width: '100%', borderTopLeftRadius: 3, borderTopRightRadius: 3, overflow: 'hidden' },
  legendRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendSwatch: { width: 10, height: 10, borderRadius: 2 },
  platformEdge: { borderLeftWidth: 4 },
  platformTag: { fontWeight: '700' },
  field: { flex: 1, gap: 4 },
  fieldRow: { flexDirection: 'row', gap: spacing.sm },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.sm,
    color: colors.textPrimary,
    fontSize: 15,
    backgroundColor: colors.surfaceSunk,
  },
});
