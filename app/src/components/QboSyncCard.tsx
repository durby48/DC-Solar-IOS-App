import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AppText, Button, Card } from '@/components/ui';
import { colors, spacing } from '@/constants/theme';
import { fetchQboSyncStatus, syncAllNow, syncJobNow, type QboSyncStatus } from '@/lib/qboSync';

/**
 * Systems Management → QuickBooks → "Automatic sync" (2026-12-07, admins).
 * Jobs, estimates and invoices reach QuickBooks by themselves (qbo-sync); this
 * card shows any job that is still pending or failed — with QuickBooks' reason —
 * and lets an admin retry one job or everything.
 */
export function QboSyncCard() {
  const [status, setStatus] = useState<QboSyncStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchQboSyncStatus();
    if (res.ok) {
      setStatus(res.value);
      setError(null);
    } else setError(res.message);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<{ ok: true } | { ok: false; message: string }>) => {
    setBusy(key);
    const res = await fn();
    if (!res.ok) setError(res.message);
    await load();
    setBusy(null);
  };

  const open = status?.jobs.filter((j) => j.state !== 'linked') ?? [];
  const lastErrors = status?.recent.filter((r) => !r.ok).slice(0, 5) ?? [];

  return (
    <Card style={styles.card}>
      <View style={styles.row}>
        <Ionicons name="sync" size={24} color={colors.olive} />
        <View style={styles.flex}>
          <AppText variant="heading">Automatic sync</AppText>
          <AppText variant="caption" color={colors.textSecondary}>
            New jobs, estimates and billed invoices go to QuickBooks by themselves. Expenses and bank money never do —
            the bank feed brings those, and you pick every job yourself.
          </AppText>
        </View>
      </View>

      {!status && !error ? <ActivityIndicator color={colors.olive} /> : null}
      {error ? (
        <AppText variant="caption" color={colors.danger}>
          {error}
        </AppText>
      ) : null}

      {status ? (
        <AppText variant="bodyStrong">
          {status.counts.linked} jobs in sync · {status.counts.pending} waiting · {status.counts.error} with a problem
        </AppText>
      ) : null}

      {open.map((j) => (
        <View key={j.jobId} style={styles.job}>
          <Ionicons
            name={j.state === 'error' ? 'alert-circle' : 'time-outline'}
            size={18}
            color={j.state === 'error' ? colors.danger : colors.textMuted}
          />
          <View style={styles.flex}>
            <AppText variant="bodyStrong" numberOfLines={1}>
              {[j.jobNumber, j.name].filter(Boolean).join(' ')}
            </AppText>
            <AppText variant="caption" color={j.state === 'error' ? colors.danger : colors.textMuted}>
              {j.state === 'error' ? (j.message ?? 'Failed — see the log.') : 'Waiting for the next sync.'}
            </AppText>
          </View>
          <Button
            label="Sync now"
            size="sm"
            variant="secondary"
            loading={busy === j.jobId}
            disabled={busy != null}
            onPress={() => void run(j.jobId, () => syncJobNow(j.jobId))}
          />
        </View>
      ))}

      {lastErrors.length ? (
        <View style={styles.log}>
          <AppText variant="caption" color={colors.textMuted}>
            Recent problems
          </AppText>
          {lastErrors.map((r, i) => (
            <AppText key={`${r.created_at}-${i}`} variant="caption" color={colors.textSecondary}>
              {new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {r.kind}: {r.message}
            </AppText>
          ))}
        </View>
      ) : null}

      {status ? (
        <Button
          label="Sync everything now"
          variant="secondary"
          icon="sync"
          loading={busy === 'all'}
          disabled={busy != null}
          onPress={() => void run('all', syncAllNow)}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  job: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  log: { gap: spacing.xs },
});
