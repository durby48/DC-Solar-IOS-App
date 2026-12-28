import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSyncExternalStore, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, crmBrand, radii, spacing } from '@/constants/theme';

/**
 * One drop-down section of the CRM's right column (2026-12-28, Devon:
 * "everything in the right column should have a drop down"). A tap anywhere on
 * the title row opens or closes it. Which sections are open is remembered on
 * the device and shared by every record, so the column stays the way you set
 * it as you click down the list.
 *
 * `right` holds the section's own action (add, edit, open). An action that
 * shows something inside the section calls `openPanel(id)` first.
 */

const STORE_KEY = 'dc.crm.panels.v1';
/** Open until you close them; every other section starts closed. */
const OPEN_BY_DEFAULT = ['tags', 'contact', 'lead', 'current job'];

type OpenMap = Record<string, boolean>;
const store: { map: OpenMap; loaded: boolean; listeners: Set<() => void> } = {
  map: {},
  loaded: false,
  listeners: new Set(),
};

function parse(raw: string | null): OpenMap {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? (value as OpenMap) : {};
  } catch {
    return {};
  }
}

function notify() {
  store.listeners.forEach((l) => l());
}

function load() {
  if (store.loaded) return;
  store.loaded = true;
  if (Platform.OS === 'web') {
    try {
      if (typeof localStorage !== 'undefined') store.map = parse(localStorage.getItem(STORE_KEY));
    } catch {
      // Blocked storage: the defaults are fine.
    }
    return;
  }
  void AsyncStorage.getItem(STORE_KEY)
    .then((raw) => {
      // Anything tapped before this landed wins.
      store.map = { ...parse(raw), ...store.map };
      notify();
    })
    .catch(() => undefined);
}

function subscribe(listener: () => void) {
  load();
  store.listeners.add(listener);
  return () => {
    store.listeners.delete(listener);
  };
}

function isOpen(id: string): boolean {
  load();
  return store.map[id] ?? OPEN_BY_DEFAULT.includes(id);
}

export function setPanel(id: string, open: boolean) {
  if (isOpen(id) === open) return;
  store.map = { ...store.map, [id]: open };
  notify();
  void AsyncStorage.setItem(STORE_KEY, JSON.stringify(store.map)).catch(() => undefined);
}

export function openPanel(id: string) {
  setPanel(id, true);
}

export function PanelSection({
  id,
  title,
  right,
  children,
}: {
  /** Defaults to the title without its count: "Tasks · 2" → "tasks". */
  id?: string;
  title: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  const key = id ?? title.split(' · ')[0].toLowerCase();
  const open = useSyncExternalStore(
    subscribe,
    () => isOpen(key),
    () => OPEN_BY_DEFAULT.includes(key),
  );
  const toggle = () => setPanel(key, !open);
  return (
    <View style={[styles.section, open && styles.sectionOpen]}>
      <View style={styles.head}>
        <Pressable
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: open }}
          style={({ pressed }) => [styles.titleButton, pressed && styles.pressed]}>
          <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={15} color={colors.gold} />
          <Text style={[styles.title, open && styles.titleOpen]} numberOfLines={1}>
            {title}
          </Text>
        </Pressable>
        {right ? <View style={styles.right}>{right}</View> : null}
      </View>
      {open ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  sectionOpen: { borderColor: colors.borderStrong },
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 42 },
  titleButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 42,
    paddingLeft: spacing.sm + 2,
    paddingRight: spacing.sm,
  },
  title: { flex: 1, color: colors.inkSoft, fontSize: 14, fontWeight: '700' },
  titleOpen: { color: crmBrand.fg, fontWeight: '800' },
  right: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.md },
  body: { gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.md, paddingTop: 2 },
  pressed: { opacity: 0.6 },
});
