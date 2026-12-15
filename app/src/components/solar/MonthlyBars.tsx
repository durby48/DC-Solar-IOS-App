import { StyleSheet, Text, View } from 'react-native';

import { colors, spacing } from '@/constants/theme';
import { MONTHS } from '@/lib/solar/types';

/** Production (evergreen) vs usage (gold) by month — plain Views, every platform. */
export function MonthlyBars({ production, usage, height = 150 }: { production: readonly number[]; usage: readonly number[] | null; height?: number }) {
  const max = Math.max(1, ...production, ...(usage ?? []));
  return (
    <View>
      <View style={[styles.chart, { height }]}>
        {MONTHS.map((m, i) => (
          <View key={m} style={styles.slot}>
            <View style={styles.pair}>
              <View style={[styles.bar, styles.prod, { height: Math.max(1, ((production[i] ?? 0) / max) * height) }]} />
              {usage ? <View style={[styles.bar, styles.use, { height: Math.max(1, ((usage[i] ?? 0) / max) * height) }]} /> : null}
            </View>
          </View>
        ))}
      </View>
      <View style={styles.labels}>
        {MONTHS.map((m) => (
          <Text key={m} style={styles.label}>
            {m[0]}
          </Text>
        ))}
      </View>
      <View style={styles.legend}>
        <View style={[styles.sw, styles.prod]} />
        <Text style={styles.legendText}>Production</Text>
        {usage ? (
          <>
            <View style={[styles.sw, styles.use]} />
            <Text style={styles.legendText}>Usage</Text>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chart: { flexDirection: 'row', alignItems: 'flex-end', borderBottomWidth: 1, borderBottomColor: colors.line },
  slot: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  pair: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  bar: { width: 9, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  prod: { backgroundColor: colors.olive },
  use: { backgroundColor: colors.gold },
  labels: { flexDirection: 'row', marginTop: 4 },
  label: { flex: 1, textAlign: 'center', color: colors.textMuted, fontSize: 11, fontWeight: '600' },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: spacing.xs },
  sw: { width: 10, height: 10, borderRadius: 2 },
  legendText: { color: colors.textSecondary, fontSize: 12, fontWeight: '600', marginRight: spacing.sm },
});
