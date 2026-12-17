import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import {
  AnimatedPressable,
  AppText,
  Card,
  EmptyState,
  FadeInUp,
  Pill,
  Screen,
  SectionHeader,
  SkeletonList,
} from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { formatShortDate } from '@/lib/dates';
import {
  canViewResults,
  fetchAllResults,
  fetchMyForms,
  type FormResults,
  type MyForm,
} from '@/lib/hrForms';
import { useRoleGate } from '@/lib/role';

/**
 * `/forms` (2026-12-17) — Human Resources → Forms.
 *
 * Everyone: the forms the office sent them (Christmas questions, the end of
 * year review), each marked To do or Done; a tap opens `/forms/[id]`.
 * Viewers (Devon and Isaiah, `hr_form_viewers`): below that, every form's
 * completion count; a tap opens `/forms/results?id=…` with each person's
 * status and answers. RLS decides what loads — this screen only draws it.
 */
export default function FormsScreen() {
  const { phase, role } = useRoleGate();
  const [mine, setMine] = useState<MyForm[] | null>(null);
  const [mineState, setMineState] = useState<'loading' | 'ok' | 'unavailable'>('loading');
  const [viewer, setViewer] = useState(false);
  const [results, setResults] = useState<FormResults[] | null>(null);

  const load = useCallback(async () => {
    if (!role?.email) return;
    const [my, canView] = await Promise.all([fetchMyForms(role.email), canViewResults()]);
    if (my.status === 'ok') {
      setMine(my.data);
      setMineState('ok');
    } else setMineState('unavailable');
    setViewer(canView);
    if (canView) {
      const all = await fetchAllResults();
      setResults(all.status === 'ok' ? all.data : []);
    }
  }, [role?.email]);

  // Reload on focus so a form just submitted flips to Done.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const todo = (mine ?? []).filter((m) => !m.mine.submitted_at && m.form.is_open).length;

  return (
    <>
      <Stack.Screen options={{ title: 'Forms' }} />
      <Screen edges={[]}>
        <View style={styles.section}>
          <SectionHeader
            title="Your forms"
            subtitle={todo > 0 ? `${todo} to fill out` : undefined}
            icon="document-text-outline"
            accent={hubColors.hr.fg}
          />
          {phase === 'ready' && !role ? (
            <Card>
              <EmptyState icon="lock-closed" title="Sign in to see your forms" />
            </Card>
          ) : mineState === 'loading' ? (
            <SkeletonList count={2} height={76} />
          ) : mineState === 'unavailable' ? (
            <Card>
              <EmptyState
                icon="cloud-offline"
                title="Forms not available right now"
                body="Try again once you are back on a signal."
              />
            </Card>
          ) : (mine ?? []).length === 0 ? (
            <Card>
              <EmptyState icon="checkmark-done" title="No forms for you" body="When the office sends you one, it shows up here." />
            </Card>
          ) : (
            <Card padded={false}>
              {(mine ?? []).map((m, index) => {
                const done = !!m.mine.submitted_at;
                return (
                  <FadeInUp key={m.form.id} index={index}>
                    <AnimatedPressable
                      onPress={() => router.push({ pathname: '/forms/[id]', params: { id: m.form.id } } as never)}
                      haptic="tapLight"
                      scaleTo={0.99}
                      accessibilityRole="button"
                      accessibilityLabel={`${m.form.title}, ${done ? 'done' : 'to do'}`}
                      style={[styles.row, index > 0 && styles.rowBorderTop]}>
                      <View style={[styles.iconWrap, { backgroundColor: done ? colors.mintSoft : colors.amberSoft }]}>
                        <Ionicons
                          name={done ? 'checkmark' : 'create-outline'}
                          size={18}
                          color={done ? colors.mintDeep : colors.amberDeep}
                        />
                      </View>
                      <View style={styles.rowBody}>
                        <AppText variant="bodyStrong">{m.form.title}</AppText>
                        <AppText variant="caption" color={colors.textMuted}>
                          {done
                            ? `Sent in ${formatShortDate(m.mine.submitted_at!.slice(0, 10))}${m.form.is_open ? ' · tap to change' : ''}`
                            : (m.form.subtitle ?? 'Tap to fill it out')}
                        </AppText>
                      </View>
                      <Pill
                        label={done ? 'Done' : 'To do'}
                        bg={done ? colors.mintSoft : colors.amberSoft}
                        fg={done ? colors.mintDeep : colors.amberDeep}
                      />
                    </AnimatedPressable>
                  </FadeInUp>
                );
              })}
            </Card>
          )}
        </View>

        {viewer ? (
          <View style={styles.section}>
            <SectionHeader
              title="Results"
              subtitle="Only you and Isaiah see this"
              icon="stats-chart-outline"
              accent={hubColors.hr.fg}
            />
            {results === null ? (
              <SkeletonList count={2} height={64} />
            ) : results.length === 0 ? (
              <Card>
                <EmptyState icon="document-outline" title="No forms yet" />
              </Card>
            ) : (
              <Card padded={false}>
                {results.map((r, index) => {
                  const done = r.recipients.filter((x) => x.submitted_at).length;
                  const total = r.recipients.length;
                  return (
                    <AnimatedPressable
                      key={r.form.id}
                      onPress={() => router.push({ pathname: '/forms/results', params: { id: r.form.id } } as never)}
                      haptic="tapLight"
                      scaleTo={0.99}
                      accessibilityRole="button"
                      accessibilityLabel={`${r.form.title} results, ${done} of ${total} done`}
                      style={[styles.row, index > 0 && styles.rowBorderTop]}>
                      <View style={styles.rowBody}>
                        <AppText variant="bodyStrong">{r.form.title}</AppText>
                        <View style={styles.bar}>
                          <View style={[styles.barFill, { width: `${total ? (done / total) * 100 : 0}%` }]} />
                        </View>
                      </View>
                      <AppText variant="bodyStrong" color={hubColors.hr.fg}>
                        {done}/{total}
                      </AppText>
                      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
                    </AnimatedPressable>
                  );
                })}
              </Card>
            )}
          </View>
        ) : null}
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: spacing.sm, gap: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    backgroundColor: colors.surface,
  },
  rowBorderTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  iconWrap: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: { flex: 1, gap: 4 },
  bar: { height: 6, borderRadius: 3, backgroundColor: colors.surfaceSunk, overflow: 'hidden' },
  barFill: { height: 6, borderRadius: 3, backgroundColor: colors.hubHr },
});

export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
