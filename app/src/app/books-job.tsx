import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { formatMoney } from '@/components/financials/format';
import { AppText, Button, Card, EmptyState, Screen, SectionHeader, StatTile } from '@/components/ui';
import { colors, hubColors, spacing } from '@/constants/theme';
import { useAdminOnlyScreen } from '@/lib/adminGate';
import { formatShortDate } from '@/lib/dates';
import { fetchJobLines, type JobLines } from '@/lib/qboBooks';

/**
 * `/books-job` (2026-12-16) — one job's profit and every expense behind it.
 *
 * Opened from Financials → "Profit by job". Read live from QuickBooks (the
 * system of record) through `qbo-books` { action: 'job_lines' }: each bank or
 * card charge tagged to the job's project, the card it was paid on, and the
 * totals by account. Nothing here comes from the app ledger.
 */

type Params = {
  qboId?: string;
  title?: string;
  jobId?: string;
  start?: string;
  end?: string;
  income?: string;
  costs?: string;
  net?: string;
};

export default function BooksJobScreen() {
  const gate = useAdminOnlyScreen();
  const p = useLocalSearchParams<Params>();
  const [data, setData] = useState<JobLines | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!p.qboId) return;
    setLoading(true);
    setError(null);
    const res = await fetchJobLines(p.qboId, p.start, p.end);
    if (res.ok) setData(res.value);
    else setError(res.message);
    setLoading(false);
  }, [p.qboId, p.start, p.end]);

  useFocusEffect(
    useCallback(() => {
      if (gate.phase === 'ready' && gate.isAdmin) void load();
    }, [gate.phase, gate.isAdmin, load]),
  );

  if (gate.blocked) return null;

  const income = Number(p.income ?? 0);
  const costs = Number(p.costs ?? 0);
  const net = Number(p.net ?? 0);

  return (
    <Screen edges={[]} refreshing={loading && !!data} onRefresh={() => void load()} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: 'Job profit' }} />

      <AppText variant="bodyStrong">{p.title ?? 'Job'}</AppText>
      {p.start && p.end ? (
        <AppText variant="caption" color={colors.textMuted}>
          QuickBooks, cash basis · {formatShortDate(p.start)} to {formatShortDate(p.end)}
        </AppText>
      ) : null}

      <View style={styles.tiles}>
        <StatTile label="Income" value={income} prefix="$" tone={1} compact style={styles.tile} />
        <StatTile label="Costs" value={costs} prefix="$" compact style={styles.tile} />
        <StatTile label="Profit" value={net} prefix="$" tone="olive" compact style={styles.tile} />
      </View>

      {p.jobId ? (
        <Button label="Open the job" variant="secondary" size="sm" onPress={() => router.push({ pathname: '/job/[id]', params: { id: p.jobId! } })} />
      ) : null}

      {error ? (
        <Card style={styles.errorCard}>
          <AppText variant="bodyStrong">Could not load the expenses</AppText>
          <AppText variant="caption" color={colors.textSecondary}>{error}</AppText>
        </Card>
      ) : null}

      {!data && !error ? <ActivityIndicator color={hubColors.systems.fg} style={styles.loading} /> : null}

      {data && data.accounts.length ? (
        <>
          <SectionHeader title="By category" subtitle={`${formatMoney(data.total)} in ${data.lines.length} expense${data.lines.length === 1 ? '' : 's'}`} icon="pie-chart" />
          <Card padded={false}>
            {data.accounts.map((a) => (
              <View key={a.account} style={styles.row}>
                <AppText variant="body" style={styles.flex} numberOfLines={1}>{a.account}</AppText>
                <AppText variant="numeric">{formatMoney(a.total)}</AppText>
              </View>
            ))}
          </Card>
        </>
      ) : null}

      {data ? (
        data.lines.length ? (
          <>
            <SectionHeader title="Every expense" subtitle="Newest first. Refunds show as negative." icon="receipt" />
            <Card padded={false}>
              {data.lines.map((l) => (
                <View key={`${l.type}:${l.id}:${l.lineId}`} style={styles.row}>
                  <View style={styles.flex}>
                    <AppText variant="bodyStrong" numberOfLines={1}>{l.payee ?? l.memo ?? 'Expense'}</AppText>
                    <AppText variant="caption" color={colors.textMuted} numberOfLines={2}>
                      {[formatShortDate(l.date), l.account, l.paidFrom].filter(Boolean).join(' · ')}
                    </AppText>
                  </View>
                  <AppText variant="numeric" color={l.amount < 0 ? colors.olive : undefined}>{formatMoney(l.amount)}</AppText>
                </View>
              ))}
            </Card>
          </>
        ) : (
          <EmptyState icon="receipt" title="No expenses on this job" body="Nothing in QuickBooks is tagged to this job in this period." />
        )
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingBottom: spacing.xxl },
  flex: { flex: 1 },
  loading: { marginTop: spacing.xl },
  tiles: { flexDirection: 'row', gap: spacing.sm },
  tile: { flex: 1 },
  errorCard: { gap: spacing.xs, borderColor: colors.danger, borderWidth: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});

export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
