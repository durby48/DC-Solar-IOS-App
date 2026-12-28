import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import KeypadScreen from '@/app/phone/keypad';
import RecentsScreen from '@/app/phone/recents';
import { Inbox } from '@/components/comms/Inbox';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';

/**
 * Phone inside the CRM workspace (2026-12-28, Devon: "when I click on the
 * phone, I don't see the dial pad"). With room, the dial pad stays open on the
 * right and Messages / Recents share the left; with less, it is the third tab.
 * The bodies are the Phone section's own screens, so nothing can drift.
 */
const SPLIT_AT = 860;
const TABS = [
  { key: 'messages', label: 'Messages', icon: 'chatbubbles' },
  { key: 'recents', label: 'Recents', icon: 'time' },
  { key: 'pad', label: 'Dial pad', icon: 'keypad' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

export function PhonePane() {
  const [width, setWidth] = useState(0);
  const [tab, setTab] = useState<TabKey>('messages');
  const split = width >= SPLIT_AT;
  const shown: TabKey = split && tab === 'pad' ? 'messages' : tab;

  return (
    <View style={styles.pane} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 ? (
        <>
          <View style={styles.main}>
            <View style={styles.tabs}>
              {TABS.filter((t) => !(split && t.key === 'pad')).map((t) => {
                const on = t.key === shown;
                return (
                  <Pressable
                    key={t.key}
                    onPress={() => setTab(t.key)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={({ pressed }) => [styles.tab, on && styles.tabOn, pressed && styles.pressed]}>
                    <Ionicons name={t.icon} size={15} color={on ? colors.textInverse : crmBrand.fg} />
                    <Text style={[styles.tabText, on && styles.tabTextOn]}>{t.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.body}>
              {shown === 'messages' ? (
                <Inbox showSettingsLink besidePad={split} />
              ) : shown === 'recents' ? (
                <RecentsScreen />
              ) : (
                <KeypadScreen />
              )}
            </View>
          </View>
          {split ? (
            <View style={styles.pad}>
              <Text style={styles.padTitle}>Dial pad</Text>
              <View style={styles.body}>
                <KeypadScreen />
              </View>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pane: { flex: 1, flexDirection: 'row', backgroundColor: colors.surfaceAlt },
  main: { flex: 1, minWidth: 0 },
  body: { flex: 1 },
  tabs: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
  },
  tabOn: { backgroundColor: crmBrand.ground, borderColor: crmBrand.ground },
  tabText: { color: crmBrand.fg, fontSize: 13, fontWeight: '700' },
  tabTextOn: { color: colors.textInverse },
  pad: { width: 360, borderLeftWidth: 1, borderLeftColor: colors.line },
  padTitle: { color: crmBrand.fg, fontSize: 15, fontWeight: '800', paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  pressed: { opacity: 0.6 },
});
