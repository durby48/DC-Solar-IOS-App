import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';

import { colors, radii, spacing } from '@/constants/theme';

/** Small form pieces for the solar proposal editor (2026-12-14). */

export function Panel({ title, right, children, style }: { title?: string; right?: ReactNode; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[styles.panel, style]}>
      {title || right ? (
        <View style={styles.panelHead}>
          {title ? <Text style={styles.panelTitle}>{title}</Text> : <View />}
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Row({ children, wrap = true }: { children: ReactNode; wrap?: boolean }) {
  return <View style={[styles.row, wrap && styles.wrap]}>{children}</View>;
}

export function Field({ label, hint, children, width }: { label: string; hint?: string | null; children: ReactNode; width?: number | 'full' }) {
  return (
    <View style={[styles.field, width === 'full' ? styles.full : width ? { width } : null]}>
      <Text style={styles.label}>{label}</Text>
      {children}
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function TextField({
  value,
  onChange,
  placeholder,
  multiline,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      multiline={multiline}
      textAlignVertical={multiline ? 'top' : 'center'}
      style={[styles.input, multiline && styles.multi]}
    />
  );
}

function fmt(v: number | null, digits: number): string {
  if (v === null || !Number.isFinite(v)) return '';
  return String(Math.round(v * 10 ** digits) / 10 ** digits);
}

/**
 * A number box that keeps what you are typing ("0.", "12.5") and commits the
 * parsed value; an outside change of `value` rewrites the text.
 */
export function NumInput({
  value,
  onChange,
  placeholder,
  digits = 3,
  min,
  max,
  allowEmpty = true,
  suffix,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  placeholder?: string;
  digits?: number;
  min?: number;
  max?: number;
  allowEmpty?: boolean;
  suffix?: string;
}) {
  const [text, setText] = useState(fmt(value, digits));
  useEffect(() => {
    const parsed = text.trim() === '' ? null : Number(text.replace(/[$,\s]/g, ''));
    if (parsed !== value && !(parsed !== null && value !== null && Math.abs(parsed - value) < 10 ** -digits)) {
      setText(fmt(value, digits));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <View style={styles.numWrap}>
      <TextInput
        value={text}
        onChangeText={(t) => {
          setText(t);
          const clean = t.replace(/[$,\s]/g, '');
          if (clean === '') {
            if (allowEmpty) onChange(null);
            return;
          }
          const n = Number(clean);
          if (!Number.isFinite(n)) return;
          if (min !== undefined && n < min) return;
          if (max !== undefined && n > max) return;
          onChange(n);
        }}
        placeholder={placeholder}
        placeholderTextColor={colors.textMuted}
        keyboardType="decimal-pad"
        inputMode="decimal"
        style={[styles.input, styles.num]}
      />
      {suffix ? <Text style={styles.suffix}>{suffix}</Text> : null}
    </View>
  );
}

export function Seg<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={styles.seg}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            onPress={() => onChange(o.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            style={[styles.segItem, on && styles.segOn]}>
            <Text style={[styles.segText, on && styles.segTextOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string | null }) {
  return (
    <View style={styles.toggle}>
      <View style={styles.flex}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {hint ? <Text style={styles.hint}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: colors.olive, false: colors.borderStrong }} />
    </View>
  );
}

export function Btn({
  label,
  onPress,
  kind = 'primary',
  disabled,
  busy,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.btn,
        kind === 'primary' ? styles.btnPrimary : kind === 'danger' ? styles.btnDanger : styles.btnSecondary,
        (pressed || disabled || busy) && styles.pressed,
      ]}>
      <Text style={[styles.btnText, kind === 'primary' ? styles.btnTextPrimary : kind === 'danger' ? styles.btnTextDanger : styles.btnTextSecondary]}>
        {busy ? 'Working…' : label}
      </Text>
    </Pressable>
  );
}

export function Stat({ label, value, tone = 'plain' }: { label: string; value: string; tone?: 'plain' | 'green' }) {
  return (
    <View style={[styles.stat, tone === 'green' && styles.statGreen]}>
      <Text style={[styles.statValue, tone === 'green' && styles.statValueGreen]} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.statLabel, tone === 'green' && styles.statLabelGreen]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Warn({ children }: { children: ReactNode }) {
  return (
    <View style={styles.warn}>
      <Text style={styles.warnText}>{children}</Text>
    </View>
  );
}

export const formStyles = StyleSheet.create({
  muted: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  body: { color: colors.textSecondary, fontSize: 13 },
  strong: { color: colors.ink, fontSize: 14, fontWeight: '800' },
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  panel: { backgroundColor: colors.surface, borderRadius: radii.md, padding: spacing.md, gap: spacing.sm, borderWidth: 1, borderColor: colors.line },
  panelHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  panelTitle: { color: colors.textSecondary, fontSize: 11, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-end' },
  wrap: { flexWrap: 'wrap' },
  field: { gap: 4, minWidth: 110, flexGrow: 1 },
  full: { width: '100%' },
  label: { color: colors.textSecondary, fontSize: 12, fontWeight: '700' },
  hint: { color: colors.textMuted, fontSize: 11, fontWeight: '500' },
  input: {
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 8,
    color: colors.ink,
    fontSize: 14,
    fontWeight: '600',
    minHeight: 40,
  },
  multi: { minHeight: 80 },
  numWrap: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  num: { flex: 1, minWidth: 60 },
  suffix: { color: colors.textMuted, fontSize: 12, fontWeight: '700' },
  seg: { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: colors.surfaceSunk, borderRadius: radii.pill, padding: 3, gap: 2, alignSelf: 'flex-start' },
  segItem: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill, minHeight: 34, justifyContent: 'center' },
  segOn: { backgroundColor: colors.olive },
  segText: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  segTextOn: { color: colors.textInverse },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 4 },
  toggleLabel: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  btn: { paddingHorizontal: spacing.md, paddingVertical: 9, borderRadius: radii.pill, minHeight: 40, justifyContent: 'center', alignItems: 'center' },
  btnPrimary: { backgroundColor: colors.sun },
  btnSecondary: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
  btnDanger: { backgroundColor: colors.dangerSoft },
  btnText: { fontSize: 14, fontWeight: '800' },
  btnTextPrimary: { color: colors.textOnAction },
  btnTextSecondary: { color: colors.ink },
  btnTextDanger: { color: colors.danger },
  stat: { flexGrow: 1, minWidth: 120, backgroundColor: colors.canvas, borderRadius: radii.sm, padding: spacing.sm, gap: 2 },
  statGreen: { backgroundColor: colors.olive },
  statValue: { color: colors.ink, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
  statValueGreen: { color: colors.textInverse },
  statLabel: { color: colors.textMuted, fontSize: 10, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.4 },
  statLabelGreen: { color: colors.textOnDarkSoft },
  warn: { backgroundColor: colors.amberSoft, borderRadius: radii.sm, padding: spacing.sm },
  warnText: { color: colors.amberDeep, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
