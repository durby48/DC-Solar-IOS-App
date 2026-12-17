import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform, Share, StyleSheet, View } from 'react-native';

import {
  AppText,
  Button,
  Card,
  Chip,
  EmptyState,
  Pill,
  Screen,
  SectionHeader,
  SkeletonList,
} from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { formatShortDate } from '@/lib/dates';
import { haptics } from '@/lib/haptics';
import {
  askedQuestions,
  averageOf,
  fetchAllResults,
  formatAnswer,
  resultsAsText,
  type FormResults,
} from '@/lib/hrForms';

/**
 * `/forms/results?id=…` (2026-12-17) — one form's results, for the people on
 * `hr_form_viewers` (Devon and Isaiah). Anyone else gets nothing back from
 * RLS and sees the empty state.
 *
 * Two views: By person (each answer sheet) and By question (every answer to
 * one question together, with the average for 1-10 and wage questions).
 * "Share results" hands the whole thing out as plain text, so it can go to an
 * agent (the Christmas social post, a review summary) or into the vault.
 */
type View_ = 'person' | 'question';

export default function FormResultsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [data, setData] = useState<FormResults | null | 'none'>(null);
  const [view, setView] = useState<View_>('person');
  const [copied, setCopied] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      fetchAllResults().then((res) => {
        if (cancelled) return;
        const found = res.status === 'ok' ? res.data.find((r) => r.form.id === id) : undefined;
        setData(found ?? 'none');
      });
      return () => {
        cancelled = true;
      };
    }, [id]),
  );

  const share = async () => {
    if (!data || data === 'none') return;
    const text = resultsAsText(data);
    if (Platform.OS === 'web') {
      await Clipboard.setStringAsync(text);
      setCopied(true);
      haptics.success();
      return;
    }
    await Share.share({ title: data.form.title, message: text });
  };

  if (data === null) {
    return (
      <>
        <Stack.Screen options={{ title: 'Results' }} />
        <Screen edges={[]}>
          <SkeletonList count={4} height={80} />
        </Screen>
      </>
    );
  }
  if (data === 'none') {
    return (
      <>
        <Stack.Screen options={{ title: 'Results' }} />
        <Screen edges={[]}>
          <Card>
            <EmptyState icon="lock-closed" title="Results not available" body="Only Devon and Isaiah can see form results." />
          </Card>
        </Screen>
      </>
    );
  }

  const { form, recipients } = data;
  const done = recipients.filter((r) => r.submitted_at);
  const questions = askedQuestions(form);

  return (
    <>
      <Stack.Screen options={{ title: form.title }} />
      <Screen edges={[]}>
        <Card style={styles.summary}>
          <AppText variant="display" color={hubColors.hr.fg}>
            {done.length}/{recipients.length}
          </AppText>
          <AppText variant="body" color={colors.textSecondary}>
            filled out
          </AppText>
          <View style={styles.bar}>
            <View
              style={[styles.barFill, { width: `${recipients.length ? (done.length / recipients.length) * 100 : 0}%` }]}
            />
          </View>
        </Card>

        <View style={styles.section}>
          <SectionHeader title="Completion" icon="people-outline" accent={hubColors.hr.fg} />
          <Card padded={false}>
            {recipients.map((r, index) => (
              <View key={r.id} style={[styles.row, index > 0 && styles.rowBorderTop]}>
                <Ionicons
                  name={r.submitted_at ? 'checkmark-circle' : 'time-outline'}
                  size={20}
                  color={r.submitted_at ? colors.mintDeep : colors.amberDeep}
                />
                <AppText variant="bodyStrong" style={styles.flex}>
                  {r.display_name ?? r.email}
                </AppText>
                {r.submitted_at ? (
                  <Pill label={formatShortDate(r.submitted_at.slice(0, 10))} bg={colors.mintSoft} fg={colors.mintDeep} />
                ) : (
                  <Pill label="Waiting" bg={colors.amberSoft} fg={colors.amberDeep} />
                )}
              </View>
            ))}
          </Card>
        </View>

        <View style={styles.section}>
          <SectionHeader title="Answers" icon="chatbubbles-outline" accent={hubColors.hr.fg} />
          <View style={styles.toggle}>
            <Chip label="By person" tone="olive" selected={view === 'person'} onPress={() => setView('person')} />
            <Chip label="By question" tone="olive" selected={view === 'question'} onPress={() => setView('question')} />
          </View>
          {done.length === 0 ? (
            <Card>
              <EmptyState icon="hourglass-outline" title="No answers yet" body="Answers show up here as each person sends theirs in." />
            </Card>
          ) : view === 'person' ? (
            done.map((r) => (
              <Card key={r.id} style={styles.sheet}>
                <AppText variant="heading">{r.display_name ?? r.email}</AppText>
                {questions.map((q) => (
                  <View key={q.id} style={styles.answer}>
                    <AppText variant="caption" color={colors.textMuted}>
                      {q.label}
                    </AppText>
                    <AppText variant="body">{formatAnswer(q, r.answers?.[q.id])}</AppText>
                  </View>
                ))}
              </Card>
            ))
          ) : (
            questions.map((q) => {
              const avg = q.kind === 'scale' || q.kind === 'money' ? averageOf(q, done) : null;
              return (
                <Card key={q.id} style={styles.sheet}>
                  <AppText variant="bodyStrong">{q.label}</AppText>
                  {avg !== null ? (
                    <View style={styles.avg}>
                      <AppText variant="caption" color={hubColors.hr.deep}>
                        Average: {q.kind === 'money' ? `$${avg.toFixed(2)} / hr` : `${avg.toFixed(1)} / 10`}
                      </AppText>
                    </View>
                  ) : null}
                  {done.map((r) => (
                    <View key={r.id} style={styles.answer}>
                      <AppText variant="caption" color={colors.textMuted}>
                        {r.display_name ?? r.email}
                      </AppText>
                      <AppText variant="body">{formatAnswer(q, r.answers?.[q.id])}</AppText>
                    </View>
                  ))}
                </Card>
              );
            })
          )}
        </View>

        <Button
          label={copied ? 'Copied' : Platform.OS === 'web' ? 'Copy results' : 'Share results'}
          icon={Platform.OS === 'web' ? 'copy-outline' : 'share-outline'}
          variant="secondary"
          fullWidth
          onPress={share}
        />
        <AppText variant="caption" color={colors.textMuted} align="center">
          Paste the results into an agent chat to make the Christmas post or summarize the reviews.
        </AppText>
        <View style={styles.bottomSpace} />
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  section: { marginTop: spacing.sm, gap: spacing.sm },
  summary: { alignItems: 'center', gap: 2 },
  bar: {
    alignSelf: 'stretch',
    height: 8,
    borderRadius: 4,
    marginTop: spacing.sm,
    backgroundColor: colors.surfaceSunk,
    overflow: 'hidden',
  },
  barFill: { height: 8, borderRadius: 4, backgroundColor: colors.hubHr },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    backgroundColor: colors.surface,
  },
  rowBorderTop: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  toggle: { flexDirection: 'row', gap: spacing.sm },
  sheet: { gap: spacing.sm },
  answer: { gap: 2 },
  avg: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.sm,
    backgroundColor: hubColors.hr.bg,
  },
  bottomSpace: { height: spacing.xl },
});

export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
