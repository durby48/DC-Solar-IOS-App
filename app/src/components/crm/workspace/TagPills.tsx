import { StyleSheet, Text, View } from 'react-native';

import { colors, radii } from '@/constants/theme';
import { TYPE_COLD_CALL, TYPE_CUSTOMER, TYPE_LEAD, TYPE_REFERRAL } from '@/lib/crmTags';

/**
 * The two CRM tags (2026-12-28). The TYPE tag is a solid brand fill, one
 * colour per built-in type, so a glance down the list sorts cold calls from
 * customers; the SERVICE tag is outlined, so the two never read as the same
 * kind of thing. A tag somebody typed in gets the neutral sand fill.
 */

const TYPE_TONE: Record<string, { bg: string; fg: string }> = {
  [TYPE_LEAD.toLowerCase()]: { bg: colors.sun, fg: colors.textOnAction },
  [TYPE_CUSTOMER.toLowerCase()]: { bg: colors.olive, fg: colors.textInverse },
  [TYPE_REFERRAL.toLowerCase()]: { bg: colors.sageSoft, fg: colors.sageDeep },
  [TYPE_COLD_CALL.toLowerCase()]: { bg: colors.oliveDeep, fg: colors.brassOnDark },
};
const CUSTOM_TONE = { bg: colors.tan, fg: colors.ink };

export function TagPills({ type, service }: { type: string | null; service: string | null }) {
  if (!type && !service) return null;
  const tone = type ? (TYPE_TONE[type.toLowerCase()] ?? CUSTOM_TONE) : CUSTOM_TONE;
  return (
    <View style={styles.row}>
      {type ? (
        <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.bg }]}>
          <Text style={[styles.text, { color: tone.fg }]} numberOfLines={1}>
            {type}
          </Text>
        </View>
      ) : null}
      {service ? (
        <View style={[styles.pill, styles.service]}>
          <Text style={[styles.text, styles.serviceText]} numberOfLines={1}>
            {service}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 },
  pill: { flexShrink: 1, borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 1.5 },
  service: { backgroundColor: colors.surface, borderColor: colors.sage },
  text: { fontSize: 11, fontWeight: '700' },
  serviceText: { color: colors.sageDeep },
});
