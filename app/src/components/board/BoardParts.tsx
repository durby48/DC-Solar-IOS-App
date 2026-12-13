import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { agentColors, cardHref, initials, type BoardAgent, type BoardCard, type CardSeverity } from '@/lib/board';
import { tapLight } from '@/lib/haptics';

/**
 * Small Boardroom pieces (2026-12-13): the agent's initials avatar, the seat
 * at the table, and a briefing card. Colours are seat tokens from
 * constants/theme (hue as the avatar fill under `textInverse`, Soft as the
 * tint) — no new colours.
 */

export function AgentAvatar({ agent, size = 44, active = false }: { agent: Pick<BoardAgent, 'display_name' | 'color'>; size?: number; active?: boolean }) {
  const c = agentColors(agent.color);
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: c.fg, borderColor: active ? colors.sun : 'transparent' },
      ]}>
      <AppText variant="bodyStrong" color={colors.textInverse} style={{ fontSize: size * 0.36 }}>
        {initials(agent.display_name)}
      </AppText>
    </View>
  );
}

export function AgentSeat({
  agent,
  status,
  active,
  onPress,
}: {
  agent: BoardAgent;
  status: 'briefed' | 'old' | 'none';
  active: boolean;
  onPress: () => void;
}) {
  const c = agentColors(agent.color);
  return (
    <Pressable
      onPress={() => {
        tapLight();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`${agent.display_name}, ${agent.role}`}
      style={({ pressed }) => [styles.seat, { borderColor: active ? c.fg : colors.border, backgroundColor: active ? c.bg : colors.surface }, pressed && styles.pressed]}>
      <AgentAvatar agent={agent} active={active} />
      <AppText variant="bodyStrong" numberOfLines={1} align="center">
        {agent.display_name}
      </AppText>
      <AppText variant="caption" color={colors.textSecondary} numberOfLines={1} align="center">
        {agent.role}
      </AppText>
      <View style={styles.seatStatus}>
        <Ionicons
          name={status === 'briefed' ? 'checkmark-circle' : status === 'old' ? 'time-outline' : 'ellipse-outline'}
          size={13}
          color={status === 'briefed' ? colors.success : colors.textMuted}
        />
        <AppText variant="caption" color={colors.textMuted}>
          {status === 'briefed' ? 'Ready' : status === 'old' ? 'Earlier' : 'No report'}
        </AppText>
      </View>
    </Pressable>
  );
}

const SEVERITY: Record<CardSeverity, { fg: string; bg: string; icon: keyof typeof Ionicons.glyphMap }> = {
  info: { fg: colors.ocean, bg: colors.skySoft, icon: 'information-circle' },
  good: { fg: colors.success, bg: colors.successSoft, icon: 'checkmark-circle' },
  warn: { fg: colors.amber, bg: colors.amberSoft, icon: 'alert-circle' },
  urgent: { fg: colors.danger, bg: colors.dangerSoft, icon: 'warning' },
};

export function BriefingCardView({ card }: { card: BoardCard }) {
  const s = SEVERITY[card.severity] ?? SEVERITY.info;
  const href = cardHref(card.link);
  const body = (
    <>
      <View style={[styles.cardIcon, { backgroundColor: s.bg }]}>
        <Ionicons name={s.icon} size={18} color={s.fg} />
      </View>
      <View style={styles.flex}>
        <View style={styles.cardTop}>
          <AppText variant="bodyStrong" style={styles.flex} numberOfLines={2}>
            {card.title}
          </AppText>
          {card.value ? (
            <AppText variant="bodyStrong" color={s.fg}>
              {card.value}
            </AppText>
          ) : null}
        </View>
        {card.detail ? (
          <AppText variant="caption" color={colors.textSecondary}>
            {card.detail}
          </AppText>
        ) : null}
        {card.link?.label ? (
          <AppText variant="caption" color={colors.accentLink}>
            {card.link.label}
          </AppText>
        ) : null}
      </View>
      {href ? <Ionicons name="chevron-forward" size={18} color={colors.textMuted} /> : null}
    </>
  );
  if (!href) return <View style={styles.card}>{body}</View>;
  return (
    <Pressable
      onPress={() => {
        tapLight();
        router.push(href);
      }}
      accessibilityRole="link"
      accessibilityLabel={`${card.title}${card.value ? `, ${card.value}` : ''}. Open.`}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  avatar: { alignItems: 'center', justifyContent: 'center', borderWidth: 3 },
  seat: {
    alignItems: 'center',
    gap: 2,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 2,
    minHeight: 120,
  },
  seatStatus: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 2 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm + 2,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    minHeight: 52,
  },
  cardIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
