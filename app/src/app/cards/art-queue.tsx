import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from 'react-native';

import { AppText, Button, Card, SectionHeader, Screen } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { useAdminOnlyScreen } from '@/lib/adminGate';
import {
  fetchArtAttempts,
  fetchArtQueue,
  queueAllArt,
  refreshJobCards,
  retryAllFailedArt,
  retryArt,
  runArtWorker,
  summarize,
  type ArtAttempt,
  type ArtKind,
  type ArtQueueRow,
} from '@/lib/artQueue';

/**
 * ART QUEUE — admins only (2026-12-07).
 *
 * Every house picture (property art) and trading-card picture is drawn by the
 * `art-worker` edge function from `art_queue`. This screen shows how far the
 * queue has got, every failure with its EXACT cause (the owner's rule: "I want
 * to know exactly what the cause is"), and Retry buttons. Causes come straight
 * from `art_queue.last_cause` / `art_attempts.cause`, written server-side.
 *
 * RLS is the real barrier: both tables are admin-read only.
 */
export default function ArtQueueScreen() {
  const { phase, isAdmin, blocked } = useAdminOnlyScreen();
  const [rows, setRows] = useState<ArtQueueRow[]>([]);
  const [attempts, setAttempts] = useState<ArtAttempt[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    const [queue, recent] = await Promise.all([fetchArtQueue(), fetchArtAttempts({ limit: 25 })]);
    if (queue.ok) {
      setRows(queue.rows);
      setLoadError(null);
    } else {
      setLoadError(queue.message);
    }
    setAttempts(recent);
    setLoaded(true);
    return queue.ok ? queue.rows : [];
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (phase !== 'ready' || !isAdmin) return;
      void load();
      // Poll while anything is waiting or running.
      timer.current = setInterval(() => {
        void load();
      }, 8000);
      return () => {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
      };
    }, [phase, isAdmin, load]),
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  }, [load]);

  const property = useMemo(() => summarize(rows, 'property'), [rows]);
  const card = useMemo(() => summarize(rows, 'card'), [rows]);

  // Newest row per target, then only the failed / active ones.
  const latest = useMemo(() => {
    const map = new Map<string, ArtQueueRow>();
    for (const r of rows) {
      const key = `${r.kind}:${r.target}`;
      const seen = map.get(key);
      if (!seen || r.id > seen.id) map.set(key, r);
    }
    return [...map.values()];
  }, [rows]);
  const failed = latest.filter((r) => r.status === 'failed');
  const active = latest.filter((r) => r.status === 'running' || (r.status === 'queued' && r.lastCause));

  const act = useCallback(
    async (
      key: string,
      fn: () => Promise<{ ok: boolean; message?: string }>,
      success: (r: Record<string, unknown>) => string,
    ) => {
      setBusy(key);
      setNotice(null);
      const result = await fn();
      setBusy(null);
      if (result.ok) setNotice({ kind: 'success', message: success(result as unknown as Record<string, unknown>) });
      else setNotice({ kind: 'error', message: result.message ?? 'That did not work.' });
      void load();
    },
    [load],
  );

  const confirm = (title: string, message: string, onYes: () => void) => {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(`${title}\n\n${message}`)) onYes();
      return;
    }
    Alert.alert(title, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Go ahead', onPress: onYes },
    ]);
  };

  if (blocked) return null;

  return (
    <>
      <Stack.Screen options={{ title: 'Art queue' }} />
      <Screen edges={[]} refreshing={refreshing} onRefresh={onRefresh}>
        {phase === 'loading' || !loaded ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accentPrimary} />
          </View>
        ) : (
          <View style={styles.body}>
            {loadError ? (
              <AppText variant="caption" color={colors.danger}>
                Could not read the queue: {loadError}
              </AppText>
            ) : null}

            <Progress title="House pictures" kind="property" s={property} />
            <Progress title="Card art" kind="card" s={card} />

            <View style={styles.buttonRow}>
              <Button
                label="Run now"
                icon="play"
                size="sm"
                variant="secondary"
                loading={busy === 'run'}
                disabled={busy !== null}
                onPress={() => void act('run', runArtWorker, () => 'The worker is running.')}
              />
              <Button
                label={`Retry all failed (${failed.length})`}
                icon="refresh"
                size="sm"
                variant="secondary"
                loading={busy === 'retry-all'}
                disabled={busy !== null || failed.length === 0}
                onPress={() =>
                  void act('retry-all', retryAllFailedArt, (r) => `${String(r.count ?? 0)} put back in the queue.`)
                }
              />
            </View>

            {notice ? (
              <AppText variant="caption" color={notice.kind === 'error' ? colors.danger : colors.success}>
                {notice.message}
              </AppText>
            ) : null}

            <SectionHeader title={`Failed (${failed.length})`} icon="warning" />
            {failed.length === 0 ? (
              <AppText variant="caption" color={colors.textMuted}>
                Nothing failed.
              </AppText>
            ) : (
              failed.map((r) => (
                <Card key={r.id} style={styles.item}>
                  <View style={styles.itemHead}>
                    <AppText variant="bodyStrong" numberOfLines={1} style={styles.grow}>
                      {r.kind === 'property' ? 'House' : 'Card'} · {label(r)}
                    </AppText>
                    <Button
                      label="Retry"
                      size="sm"
                      variant="ghost"
                      icon="refresh"
                      loading={busy === `retry-${r.id}`}
                      disabled={busy !== null}
                      onPress={() => void act(`retry-${r.id}`, () => retryArt([r.id]), () => 'Queued again.')}
                    />
                  </View>
                  <AppText variant="caption" color={colors.danger}>
                    {r.lastCause ?? 'No cause recorded.'}
                  </AppText>
                  <AppText variant="caption" color={colors.textMuted}>
                    Stage: {r.lastStage ?? '—'} · tries {r.attempts}/{r.maxAttempts}
                    {r.permanent ? ' · will not fix itself — retry once the cause is fixed' : ''}
                  </AppText>
                </Card>
              ))
            )}

            {active.length > 0 ? (
              <>
                <SectionHeader title="Working / waiting to retry" icon="time" />
                {active.map((r) => (
                  <Card key={r.id} style={styles.item}>
                    <AppText variant="bodyStrong" numberOfLines={1}>
                      {r.kind === 'property' ? 'House' : 'Card'} · {label(r)} · {r.status === 'running' ? 'working…' : 'waiting'}
                    </AppText>
                    {r.lastCause ? (
                      <AppText variant="caption" color={colors.textSecondary}>
                        Last try: {r.lastCause}
                        {r.status === 'queued' && r.nextAttemptAt
                          ? ` · next try ${new Date(r.nextAttemptAt).toLocaleTimeString()}`
                          : ''}
                      </AppText>
                    ) : null}
                  </Card>
                ))}
              </>
            ) : null}

            <SectionHeader title="Start a batch" icon="color-wand" />
            <AppText variant="caption" color={colors.textMuted}>
              Each picture is one Gemini call (about 4¢). The current picture stays until its
              replacement is ready.
            </AppText>
            <View style={styles.buttonRow}>
              <Button
                label="Redraw all house pictures"
                size="sm"
                variant="secondary"
                loading={busy === 'all-property'}
                disabled={busy !== null}
                onPress={() =>
                  confirm('Redraw every house picture?', 'About 4¢ per job.', () =>
                    void act('all-property', () => queueAllArt(['property']), (r) => `${String(r.count ?? 0)} queued.`),
                  )
                }
              />
              <Button
                label="Redraw all card art"
                size="sm"
                variant="secondary"
                loading={busy === 'all-card'}
                disabled={busy !== null}
                onPress={() =>
                  confirm('Redraw every job card picture?', 'About 4¢ per card. Each waits for its house picture.', () =>
                    void act('all-card', () => queueAllArt(['card']), (r) => `${String(r.count ?? 0)} queued.`),
                  )
                }
              />
              <Button
                label="Refresh job cards from jobs"
                size="sm"
                variant="secondary"
                loading={busy === 'refresh'}
                disabled={busy !== null}
                onPress={() =>
                  void act(
                    'refresh',
                    () => refreshJobCards(),
                    (r) =>
                      `${String(r.updated)} cards updated, ${String(r.unchanged)} unchanged, ${String(r.skipped)} skipped. ` +
                      `${String(r.jobsWithoutCard)} jobs still have no card — use Sync jobs → cards.`,
                  )
                }
              />
            </View>

            <SectionHeader title="Recent attempts" icon="list" />
            {attempts.map((a) => (
              <View key={a.id} style={styles.attempt}>
                <AppText variant="caption" color={a.ok ? colors.success : colors.danger}>
                  {a.ok ? 'OK' : 'FAILED'} · {a.kind} · {a.stage}
                  {a.httpStatus ? ` · HTTP ${a.httpStatus}` : ''}
                  {a.finishReason && a.finishReason !== 'STOP' ? ` · ${a.finishReason}` : ''}
                  {a.blockReason ? ` · blocked ${a.blockReason}` : ''} · {new Date(a.createdAt).toLocaleString()}
                </AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  {a.cause}
                </AppText>
              </View>
            ))}
          </View>
        )}
      </Screen>
    </>
  );
}

function label(r: ArtQueueRow): string {
  return r.kind === 'card' ? r.target : `job ${r.target.slice(0, 8)}`;
}

function Progress({ title, kind, s }: { title: string; kind: ArtKind; s: ReturnType<typeof summarize> }) {
  const finished = s.done + s.failed;
  const pct = s.total > 0 ? finished / s.total : 0;
  return (
    <Card style={styles.item} accessibilityLabel={`${title} progress`}>
      <View style={styles.itemHead}>
        <AppText variant="bodyStrong" style={styles.grow}>
          {title}
        </AppText>
        <AppText variant="caption" color={colors.textSecondary}>
          {s.done}/{s.total} done
        </AppText>
      </View>
      <View style={styles.bar} key={kind}>
        <View style={[styles.barFill, { width: `${Math.round(pct * 100)}%` }]} />
      </View>
      <AppText variant="caption" color={colors.textMuted}>
        {s.failed} failed · {s.running} working · {s.queued} waiting
      </AppText>
    </Card>
  );
}

const styles = StyleSheet.create({
  center: { paddingVertical: spacing.xl, alignItems: 'center' },
  body: { gap: spacing.sm, paddingBottom: spacing.xl },
  buttonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  item: { gap: spacing.xs },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  grow: { flex: 1 },
  bar: { height: 8, borderRadius: radii.sm, backgroundColor: colors.surfaceSunk, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: colors.oliveMid },
  attempt: { gap: 2, paddingVertical: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
});
