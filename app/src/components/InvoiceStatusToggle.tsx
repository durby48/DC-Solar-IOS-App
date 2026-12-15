import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, View } from 'react-native';

import { AnimatedPressable, AppText } from '@/components/ui';
import { colors, radii, shadows, spacing } from '@/constants/theme';
import { haptics } from '@/lib/haptics';
import {
  INVOICE_SEND_STATUSES,
  invoiceSendStatus,
  invoiceStatusLabel,
  setInvoiceStatus,
  type InvoiceSendStatus,
} from '@/lib/invoiceStatus';

/** Fill for the ACTIVE segment, per status. Ink text clears 4.5:1 on each. */
const ACTIVE_FILL: Record<InvoiceSendStatus, string> = {
  draft: colors.surface,
  sent: colors.skySoft,
  pending: colors.sunLight,
};

function notify(message: string) {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.alert(message);
  } else {
    Alert.alert('Invoice status', message);
  }
}

/**
 * Compact Drafted / Sent / Pending segmented control for one invoice row — the
 * same pill-track pattern as the Sales tab's segments, shrunk to sit under a
 * ledger row. When the job's payments cover the invoice (`paid`), the control
 * gives way to a Paid badge: paid is derived from the money, never stored.
 *
 * Optimistic: the segment moves at once and snaps back if the write is
 * refused (RLS, offline). The error goes to `onError` when the screen has its
 * own status line, otherwise to an alert. Callers render it for admins only —
 * the two screens that use it are already admin-gated, and RLS refuses
 * everyone else anyway.
 */
export function InvoiceStatusToggle({
  entryId,
  status,
  paid,
  onChanged,
  onError,
}: {
  entryId: string;
  status: string | null | undefined;
  paid: boolean;
  onChanged?: (status: InvoiceSendStatus) => void;
  onError?: (message: string) => void;
}) {
  const [current, setCurrent] = useState<InvoiceSendStatus | null>(invoiceSendStatus(status));
  const [saving, setSaving] = useState<InvoiceSendStatus | null>(null);

  // A reload from the parent wins over local state.
  useEffect(() => {
    setCurrent(invoiceSendStatus(status));
  }, [status]);

  if (paid) {
    return (
      <View style={styles.wrap}>
        <View style={styles.paidBadge} accessibilityLabel="Invoice paid">
          <Ionicons name="checkmark-circle" size={14} color={colors.mintDeep} />
          <AppText variant="caption" color={colors.mintDeep} style={styles.paidText}>
            Paid
          </AppText>
        </View>
      </View>
    );
  }

  const pick = async (next: InvoiceSendStatus) => {
    if (saving || next === current) return;
    const previous = current;
    setCurrent(next);
    setSaving(next);
    const result = await setInvoiceStatus(entryId, next);
    setSaving(null);
    if (result.ok) {
      haptics.success();
      onChanged?.(next);
    } else {
      setCurrent(previous);
      haptics.error();
      if (onError) onError(result.message);
      else notify(result.message);
    }
  };

  return (
    <View style={styles.wrap}>
      <View
        style={styles.track}
        accessibilityRole="radiogroup"
        accessibilityLabel={`Invoice status: ${current ? invoiceStatusLabel(current) : 'not set'}`}>
        {INVOICE_SEND_STATUSES.map((option) => {
          const active = option.key === current;
          return (
            <AnimatedPressable
              key={option.key}
              onPress={() => void pick(option.key)}
              disabled={saving !== null}
              haptic="tapLight"
              scaleTo={0.96}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled: saving !== null }}
              accessibilityLabel={option.label}
              style={[
                styles.segment,
                active && styles.segmentActive,
                active && { backgroundColor: ACTIVE_FILL[option.key] },
              ]}>
              {saving === option.key ? (
                <ActivityIndicator size="small" color={colors.ink} style={styles.spinner} />
              ) : (
                <AppText
                  variant="caption"
                  color={active ? colors.ink : colors.textMuted}
                  numberOfLines={1}
                  style={[styles.segmentText, active && styles.segmentTextActive]}>
                  {option.label}
                </AppText>
              )}
            </AnimatedPressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  track: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceSunk,
    borderRadius: radii.pill,
    padding: 2,
    maxWidth: 280,
    flex: 1,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingVertical: 4,
    paddingHorizontal: spacing.sm,
    minHeight: 26,
  },
  segmentActive: { ...shadows.card },
  segmentText: { fontWeight: '700' },
  segmentTextActive: { fontWeight: '800' },
  spinner: { transform: [{ scale: 0.7 }] },
  paidBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.mintSoft,
    borderRadius: radii.pill,
    paddingVertical: 3,
    paddingHorizontal: spacing.sm,
  },
  paidText: { fontWeight: '800' },
});
