import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { AlertsBell } from '@/components/AlertsBell';
import { AppText } from '@/components/ui';
import { accentCycle, colors, hubColors, radii, spacing, type HubKey } from '@/constants/theme';
import { formatFullDate } from '@/lib/dates';
import * as haptics from '@/lib/haptics';
import { clearMyAvatar, fetchMyProfile, uploadMyAvatar } from '@/lib/profile';
import { useRole } from '@/lib/role';

/**
 * The top of Home: who you are, what day it is, and a greeting that changes
 * with the clock.
 *
 * 2026-09-12 "Sonoran dusk": the band is a colour block again — Devon chose
 * the muted cactus header over a flat charcoal one — so it sits on
 * `oliveGround` (truck evergreen since 2026-12-08) with the light
 * `textOnDark` greeting and a slim stripe of the five hub tones, in Home
 * order, under the greeting. Its bottom edge carries the truck bed's
 * double pinstripe — sage over gold, full bleed (`TruckStripe`, 2026-12-08).
 * The clock card does not overlap it; it sits below like every other card.
 *
 * It still adds the top inset itself rather than sitting inside a
 * `SafeAreaView`: it is the first scroll child on a screen with `edges={[]}`,
 * so the evergreen runs up under the status bar. The root StatusBar is dark
 * (for the cream page), so this header mounts a light one while its screen
 * is focused.
 *
 * THE AVATAR IS THE PROFILE PICTURE CONTROL. Tapping it opens a small panel
 * under the greeting rather than a modal: this band is already the top of the
 * scroll view, so a sheet would cover the thing being changed, and an inline
 * panel keeps the circle visible while you replace it. Every employee gets the
 * same panel — it is self-service, and RLS restricts each write to that
 * person's own row (see `lib/profile.ts`).
 */
export function HomeHeader({ line }: { line?: string | null } = {}) {
  // Opt out of React Compiler: the greeting and the date read the clock, and
  // memoised they froze at the tab's first mount ("Good morning" all evening,
  // yesterday's date the next day).
  'use no memo';
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const role = useRole();

  const displayName = role?.displayName ?? null;
  const firstName = displayName ? displayName.trim().split(/\s+/)[0] : null;
  const email = role?.email ?? null;

  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [hasPhoto, setHasPhoto] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Signing a private-bucket URL is a round trip, so it happens once per
  // signed-in session rather than on every render of the band.
  useEffect(() => {
    let cancelled = false;
    if (!email) {
      setAvatarUrl(null);
      setHasPhoto(false);
      setOpen(false);
      return;
    }
    fetchMyProfile().then((profile) => {
      if (cancelled) return;
      setAvatarUrl(profile?.avatarUrl ?? null);
      setHasPhoto(Boolean(profile?.avatarPath));
    });
    return () => {
      cancelled = true;
    };
  }, [email]);

  const save = useCallback(async (uri: string) => {
    setBusy(true);
    setError(null);
    const result = await uploadMyAvatar(uri);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setAvatarUrl(result.profile.avatarUrl);
    setHasPhoto(Boolean(result.profile.avatarPath));
    setOpen(false);
    haptics.success();
  }, []);

  const choosePhoto = useCallback(async () => {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.length) return;
      await save(result.assets[0].uri);
    } catch {
      setError('Could not open your photo library.');
    }
  }, [save]);

  const takePhoto = useCallback(async () => {
    setError(null);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        setError('Camera permission was not granted.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.length) return;
      await save(result.assets[0].uri);
    } catch {
      setError('Could not open the camera.');
    }
  }, [save]);

  const removePhoto = useCallback(async () => {
    setBusy(true);
    setError(null);
    const result = await clearMyAvatar();
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setAvatarUrl(null);
    setHasPhoto(false);
    setOpen(false);
    haptics.success();
  }, []);

  return (
    <View style={[styles.band, { paddingTop: insets.top + spacing.lg }]}>
      {/* Light glyphs over the evergreen band, only while Home is on screen. */}
      {focused ? <StatusBar style="light" /> : null}
      <View style={styles.row}>
        <View style={styles.text}>
          <AppText variant="display" color={colors.textOnDark} numberOfLines={2}>
            {greeting()}
            {firstName ? `, ${firstName}` : ''}
          </AppText>
          <AppText variant="body" color={colors.textOnDarkSoft}>
            {formatFullDate(new Date())}
          </AppText>
          {/* A sales rep's own DC Solar number (2026-10-06, Sales Home). */}
          {line ? (
            <AppText variant="bodyStrong" color={colors.textOnDark}>
              {line}
            </AppText>
          ) : null}
        </View>

        {/* Alerts (2026-11-08): every push this person was sent. */}
        {email ? <AlertsBell color={colors.textOnDark} /> : null}

        <Avatar
          name={displayName}
          email={email}
          url={avatarUrl}
          busy={busy}
          onPress={email ? () => setOpen((was) => !was) : undefined}
        />
      </View>

      {open ? (
        <PhotoPanel
          hasPhoto={hasPhoto}
          busy={busy}
          error={error}
          onChoose={() => void choosePhoto()}
          onTake={() => void takePhoto()}
          onRemove={() => void removePhoto()}
          onClose={() => setOpen(false)}
        />
      ) : null}

      <HubStripe />
      <TruckStripe />
    </View>
  );
}

/** The five Home hubs, in Home order — the header's one accent. */
const STRIPE: readonly HubKey[] = ['crm', 'pipeline', 'operations', 'hr', 'systems'];
/** The lighter hub tones: the jewel `fg`s vanish on evergreen. */
const STRIPE_COLORS: Record<HubKey, string> = {
  crm: colors.hubCrmBright,
  pipeline: colors.hubPipelineBright,
  operations: colors.hubOperationsBright,
  hr: colors.hubHrBright,
  systems: colors.hubSystemsBright,
};

function HubStripe() {
  return (
    <View style={styles.stripe} pointerEvents="none" accessibilityElementsHidden>
      {STRIPE.map((key) => (
        <View key={key} style={[styles.stripeSegment, { backgroundColor: STRIPE_COLORS[key] }]} />
      ))}
    </View>
  );
}

/**
 * The truck wrap's bed stripe: a sage band over a thin gold one, running the
 * full width of the band's bottom edge. Decoration only (sage is 2.6:1 on
 * evergreen, gold 4.2:1) — nothing is read from it.
 */
function TruckStripe() {
  return (
    <View style={styles.truckStripe} pointerEvents="none" accessibilityElementsHidden>
      <View style={styles.truckStripeSage} />
      <View style={styles.truckStripeGold} />
    </View>
  );
}

/**
 * Time-of-day greeting. Moved here from `(tabs)/index.tsx` when that file
 * became the hub — the greeting belongs to the header, not to the screen.
 */
export function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * The photo when there is one, initials otherwise.
 *
 * Initials sit on a stable tint — the same hash-into-`accentCycle` trick as
 * `EmployeeOfMonth` and `CustomerAvatar`, so one person is the same colour
 * everywhere in the app. Signed out (or before the role lands) there are no
 * initials to draw, so it falls back to a glyph rather than inventing a letter,
 * and it is not tappable: there is nobody to save a photo for.
 */
function Avatar({
  name,
  email,
  url,
  busy,
  onPress,
}: {
  name: string | null;
  email: string | null;
  url: string | null;
  busy: boolean;
  onPress?: () => void;
}) {
  const initials = (name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  const seed = email ?? name ?? '';
  const hash = [...seed].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const accent = accentCycle[hash % accentCycle.length];

  const inner = url ? (
    <Image
      source={{ uri: url }}
      style={styles.avatarImage}
      contentFit="cover"
      cachePolicy="memory-disk"
      transition={180}
    />
  ) : initials ? (
    <View style={[styles.avatar, { backgroundColor: accent.bg }]}>
      <AppText variant="heading" color={accent.fg}>
        {initials}
      </AppText>
    </View>
  ) : (
    <View style={[styles.avatar, styles.avatarBlank]}>
      <Ionicons name="person" size={22} color={colors.textSecondary} />
    </View>
  );

  const body = (
    <View style={styles.avatarWrap}>
      {inner}
      {/* No camera badge: the avatar is small and the badge sat on top of the
          face. Tapping it still opens the photo panel — the accessibility
          label on the Pressable below is what announces that. */}
      {busy ? (
        <View style={[styles.avatar, styles.avatarBusy]}>
          <ActivityIndicator color={colors.white} size="small" />
        </View>
      ) : null}
    </View>
  );

  if (!onPress) return body;

  return (
    <Pressable
      onPress={() => {
        haptics.tapLight();
        onPress();
      }}
      disabled={busy}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel="Change your profile photo"
      style={({ pressed }) => pressed && styles.pressed}>
      {body}
    </Pressable>
  );
}

/**
 * The action panel. Deliberately the same shape as `PhoneActionSheet` — a
 * cream card of icon-plus-label rows — so the app has one vocabulary for
 * "here are the things you can do with this".
 *
 * "Take photo" is native only. `expo-image-picker`'s camera launcher opens a
 * `getUserMedia` prompt on the web that most desktop browsers answer with a
 * webcam nobody wants a headshot from, so app.dcsolarkc.com offers the library
 * alone rather than a row that mostly disappoints.
 */
function PhotoPanel({
  hasPhoto,
  busy,
  error,
  onChoose,
  onTake,
  onRemove,
  onClose,
}: {
  hasPhoto: boolean;
  busy: boolean;
  error: string | null;
  onChoose: () => void;
  onTake: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <View style={styles.panel}>
      <View style={styles.panelHeader}>
        <Text style={styles.panelTitle}>Profile photo</Text>
        <Pressable
          onPress={onClose}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={({ pressed }) => pressed && styles.pressed}>
          <Ionicons name="close" size={18} color={colors.inkSoft} />
        </Pressable>
      </View>

      <PanelRow icon="images" label="Choose photo" disabled={busy} onPress={onChoose} />
      {Platform.OS !== 'web' ? (
        <PanelRow icon="camera" label="Take photo" disabled={busy} onPress={onTake} />
      ) : null}
      {hasPhoto ? (
        <PanelRow icon="trash" label="Remove photo" disabled={busy} danger onPress={onRemove} />
      ) : null}

      {error ? <Text style={styles.panelError}>{error}</Text> : null}
      <Text style={styles.panelNote}>Only you can change your own photo.</Text>
    </View>
  );
}

function PanelRow({
  icon,
  label,
  disabled,
  danger,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  disabled: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.panelRow,
        disabled && styles.panelRowDisabled,
        pressed && !disabled && styles.panelRowPressed,
      ]}>
      <View style={[styles.panelIcon, danger && styles.panelIconDanger]}>
        <Ionicons name={icon} size={15} color={danger ? colors.danger : hubColors.hr.fg} />
      </View>
      <Text style={[styles.panelLabel, danger && styles.panelLabelDanger]}>{label}</Text>
    </Pressable>
  );
}

const AVATAR = 48;

const styles = StyleSheet.create({
  band: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    backgroundColor: colors.oliveGround,
    gap: spacing.md,
  },
  /** Five equal segments, one per hub, in a pill. */
  stripe: {
    flexDirection: 'row',
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  stripeSegment: {
    flex: 1,
  },
  /** Full bleed: cancels the band's side and bottom padding. */
  truckStripe: {
    marginHorizontal: -spacing.lg,
    marginBottom: -spacing.md,
    paddingBottom: 3,
    gap: 2,
  },
  truckStripeSage: { height: 4, backgroundColor: colors.sage },
  truckStripeGold: { height: 2, backgroundColor: colors.sun },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  text: {
    flex: 1,
    gap: spacing.xs,
  },
  avatarWrap: {
    width: AVATAR,
    height: AVATAR,
  },
  avatar: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR / 2,
    backgroundColor: colors.surfaceSunk,
  },
  avatarBlank: {
    // A tinted well rather than a solid circle: nothing is being identified.
    backgroundColor: colors.surfaceSunk,
  },
  avatarBusy: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: AVATAR,
    height: AVATAR,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  pressed: { opacity: 0.7 },

  panel: {
    backgroundColor: colors.surfaceSunk,
    borderRadius: radii.md,
    padding: spacing.sm,
    gap: spacing.xs,
  },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xs,
    paddingBottom: spacing.xs,
  },
  panelTitle: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  panelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    padding: spacing.sm,
  },
  panelRowPressed: { backgroundColor: hubColors.hr.bg },
  panelRowDisabled: { opacity: 0.55 },
  panelIcon: {
    width: 28,
    height: 28,
    borderRadius: radii.sm,
    backgroundColor: hubColors.hr.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  panelIconDanger: { backgroundColor: colors.dangerSoft },
  panelLabel: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  panelLabelDanger: { color: colors.danger },
  panelError: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: spacing.xs,
    paddingTop: spacing.xs,
  },
  panelNote: {
    color: colors.inkSoft,
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: spacing.xs,
    paddingTop: 2,
  },
});
