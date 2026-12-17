import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, TextInput, View } from 'react-native';

import {
  AnimatedPressable,
  AppText,
  Button,
  Card,
  EmptyState,
  Screen,
  SkeletonList,
} from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import { fetchMyForms, submitForm, type Answers, type FormQuestion, type MyForm } from '@/lib/hrForms';
import { useRoleGate } from '@/lib/role';

/**
 * `/forms/[id]` (2026-12-17) — fill out one HR form.
 *
 * The form is data (`hr_forms.questions`): one-line text, a paragraph, a 1-10
 * scale, a dollars-per-hour amount, or a note that is only read. Answers go
 * through the `submit_hr_form` RPC, which re-checks everything server side;
 * the required check here only saves a round trip. A form already sent in
 * opens with its answers so it can be changed while the form is open.
 */
const SCALE = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export default function FillFormScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { phase, role } = useRoleGate();
  const [entry, setEntry] = useState<MyForm | null | 'missing'>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [moneyText, setMoneyText] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (!role?.email || !id) return;
    let cancelled = false;
    fetchMyForms(role.email).then((res) => {
      if (cancelled) return;
      const found = res.status === 'ok' ? res.data.find((m) => m.form.id === id) : undefined;
      if (!found) {
        setEntry('missing');
        return;
      }
      setEntry(found);
      const prior = found.mine.answers ?? {};
      setAnswers(prior);
      const money: Record<string, string> = {};
      for (const q of found.form.questions) {
        if (q.kind === 'money' && prior[q.id] !== undefined) money[q.id] = String(prior[q.id]);
      }
      setMoneyText(money);
    });
    return () => {
      cancelled = true;
    };
  }, [role?.email, id]);

  const set = (q: FormQuestion, value: string | number) => {
    setAnswers((prev) => ({ ...prev, [q.id]: value }));
    setError(null);
  };

  const submit = async () => {
    if (!entry || entry === 'missing') return;
    const form = entry.form;
    const out: Answers = {};
    for (const q of form.questions) {
      if (q.kind === 'note') continue;
      let v: string | number | undefined = answers[q.id];
      if (q.kind === 'money') {
        const raw = (moneyText[q.id] ?? '').replace(/[$,\s]/g, '').replace(/\/?(hr|hour)$/i, '');
        v = raw === '' ? undefined : Number(raw);
        if (v !== undefined && (!Number.isFinite(v) || v < 0 || v > 1000)) {
          setError(`Enter a dollar amount for: ${q.label}`);
          return;
        }
      }
      if (typeof v === 'string') v = v.trim();
      if (v === undefined || v === '') {
        if (q.required) {
          setError(`Please answer: ${q.label}`);
          haptics.warn();
          return;
        }
        continue;
      }
      out[q.id] = v;
    }
    setSaving(true);
    const message = await submitForm(form.id, out);
    setSaving(false);
    if (message) {
      setError(message);
      haptics.warn();
      return;
    }
    haptics.success();
    setSent(true);
  };

  const title = entry && entry !== 'missing' ? entry.form.title : 'Form';

  return (
    <>
      <Stack.Screen options={{ title }} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Screen edges={[]}>
          {phase === 'ready' && !role ? (
            <Card>
              <EmptyState icon="lock-closed" title="Sign in to fill out this form" />
            </Card>
          ) : entry === null ? (
            <SkeletonList count={4} height={90} />
          ) : entry === 'missing' ? (
            <Card>
              <EmptyState icon="document-outline" title="This form is not available" body="It may not have been sent to you." />
            </Card>
          ) : sent ? (
            <Card style={styles.thanks}>
              <Ionicons name="checkmark-circle" size={56} color={colors.mintDeep} />
              <AppText variant="title" align="center">
                Thank you!
              </AppText>
              <AppText variant="body" align="center" color={colors.textSecondary}>
                Your answers are in. Devon and Isaiah will read every one.
              </AppText>
              <Button label="Back to forms" onPress={() => router.back()} />
            </Card>
          ) : (
            <>
              {entry.form.intro ? (
                <Card style={styles.intro}>
                  <AppText variant="body">{entry.form.intro}</AppText>
                </Card>
              ) : null}
              {!entry.form.is_open ? (
                <AppText variant="caption" color={colors.danger} align="center">
                  This form is closed. Your answers can no longer be changed.
                </AppText>
              ) : null}

              {entry.form.questions.map((q, index) => {
                if (q.kind === 'note') {
                  return (
                    <View key={q.id} style={styles.note}>
                      <Ionicons name="heart" size={18} color={hubColors.hr.fg} />
                      <View style={styles.flex}>
                        <AppText variant="bodyStrong">{q.label}</AppText>
                        {q.help ? (
                          <AppText variant="body" color={colors.textSecondary}>
                            {q.help}
                          </AppText>
                        ) : null}
                      </View>
                    </View>
                  );
                }
                const number = entry.form.questions.slice(0, index + 1).filter((x) => x.kind !== 'note').length;
                return (
                  <Card key={q.id} style={styles.question}>
                    <AppText variant="bodyStrong">
                      {number}. {q.label}
                      {q.required ? '' : '  (optional)'}
                    </AppText>
                    {q.help ? (
                      <AppText variant="caption" color={colors.textMuted}>
                        {q.help}
                      </AppText>
                    ) : null}

                    {q.kind === 'scale' ? (
                      <>
                        <View style={styles.scale}>
                          {SCALE.map((n) => {
                            const on = answers[q.id] === n;
                            return (
                              <AnimatedPressable
                                key={n}
                                onPress={() => set(q, n)}
                                haptic="tapLight"
                                scaleTo={0.94}
                                accessibilityRole="button"
                                accessibilityState={{ selected: on }}
                                accessibilityLabel={`${n} out of 10`}
                                style={[styles.scaleDot, on && styles.scaleDotOn]}>
                                <AppText variant="bodyStrong" color={on ? colors.surface : colors.textPrimary}>
                                  {n}
                                </AppText>
                              </AnimatedPressable>
                            );
                          })}
                        </View>
                        {q.low || q.high ? (
                          <View style={styles.scaleEnds}>
                            <AppText variant="caption" color={colors.textMuted}>
                              1 = {q.low}
                            </AppText>
                            <AppText variant="caption" color={colors.textMuted}>
                              10 = {q.high}
                            </AppText>
                          </View>
                        ) : null}
                      </>
                    ) : q.kind === 'money' ? (
                      <View style={styles.moneyRow}>
                        <AppText variant="title">$</AppText>
                        <TextInput
                          value={moneyText[q.id] ?? ''}
                          onChangeText={(t) => {
                            setMoneyText((prev) => ({ ...prev, [q.id]: t }));
                            setError(null);
                          }}
                          placeholder="0.00"
                          placeholderTextColor={colors.textMuted}
                          keyboardType="decimal-pad"
                          style={[styles.input, styles.moneyInput]}
                          editable={entry.form.is_open}
                        />
                        <AppText variant="body" color={colors.textMuted}>
                          per hour
                        </AppText>
                      </View>
                    ) : (
                      <TextInput
                        value={typeof answers[q.id] === 'string' ? (answers[q.id] as string) : ''}
                        onChangeText={(t) => set(q, t)}
                        placeholder={q.kind === 'long' ? 'Type as much as you like' : 'Your answer'}
                        placeholderTextColor={colors.textMuted}
                        multiline={q.kind === 'long'}
                        style={[styles.input, q.kind === 'long' && styles.inputLong]}
                        editable={entry.form.is_open}
                        maxLength={4000}
                      />
                    )}
                  </Card>
                );
              })}

              {error ? (
                <AppText variant="caption" color={colors.danger} align="center">
                  {error}
                </AppText>
              ) : null}
              {entry.form.is_open ? (
                <Button
                  label={entry.mine.submitted_at ? 'Update my answers' : 'Send my answers'}
                  icon="send"
                  size="lg"
                  fullWidth
                  loading={saving}
                  onPress={submit}
                />
              ) : null}
              <View style={styles.bottomSpace} />
            </>
          )}
        </Screen>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  intro: { backgroundColor: hubColors.hr.bg, gap: spacing.sm },
  question: { gap: spacing.sm, marginTop: spacing.sm },
  note: {
    flexDirection: 'row',
    gap: spacing.sm,
    padding: spacing.md,
    marginTop: spacing.sm,
    borderRadius: radii.md,
    borderLeftWidth: 4,
    borderLeftColor: hubColors.hr.fg,
    backgroundColor: hubColors.hr.bg,
  },
  scale: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  scaleDot: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSunk,
  },
  scaleDotOn: { backgroundColor: hubColors.hr.fg, borderColor: hubColors.hr.fg },
  scaleEnds: { flexDirection: 'row', justifyContent: 'space-between' },
  moneyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  moneyInput: { flex: 0, width: 120, fontSize: 20 },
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
  inputLong: { minHeight: 110, textAlignVertical: 'top' },
  thanks: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl },
  bottomSpace: { height: spacing.xl },
});

export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
