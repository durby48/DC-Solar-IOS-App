// Deep per-weight imports, NOT `from '@expo-google-fonts/inter'`. The package
// root re-exports all 18 Inter faces and all 8 Sora faces, and Metro follows
// every `require` in it — importing from the root put 6.5 MB of .ttf into the
// web export and into every OTA update. These six paths ship 6 files.
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { Sora_700Bold } from '@expo-google-fonts/sora/700Bold';
import { Sora_800ExtraBold } from '@expo-google-fonts/sora/800ExtraBold';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useFonts } from 'expo-font';
import { DefaultTheme, Stack, ThemeProvider, router, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform, Pressable, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ConnectionBanner } from '@/components/ConnectionBanner';
import { DevViewFrame } from '@/components/DevViewBanner';
import { KeypadFab } from '@/components/KeypadFab';
import { colors } from '@/constants/theme';
import { installProblemCapture, reportAppOpen } from '@/lib/diagnostics';
import { useFinanceWidgetSync } from '@/lib/financeWidget';
import { useNotificationRouting } from '@/lib/notificationRouter';
import { configureNotificationHandler } from '@/lib/notifications';
import { useSalesConfinement } from '@/lib/salesConfinement';
import { prepareVoiceAtLaunch } from '@/lib/voice';

// 2026-12-07: catch crashes from the first moment the bundle runs — not from a
// useEffect that fires after the widget sync and voice setup (a crash in either
// of those was never recorded). Idempotent; the effect below stays as a fallback.
installProblemCapture();

/**
 * The last line before a white screen: a JS error that no screen's own
 * boundary caught (components/ScreenErrorBoundary.tsx — record screens and
 * tabs export one, so their header / tab bar survive). Recorded to
 * `client_diagnostics`; "Go to Home" restarts the JS, because at this level
 * the navigator is gone and there is nothing left to navigate with.
 */
export { RootErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';

/**
 * Web-only header back button: the native-stack header on web doesn't
 * render its back arrow (it does on iOS), so supply one explicitly.
 */
function WebBackButton() {
  return (
    <Pressable
      onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as never))}
      hitSlop={8}
      style={({ pressed }) => [{ paddingRight: 12, opacity: pressed ? 0.6 : 1 }]}>
      <Ionicons name="chevron-back" size={24} color={colors.textOnDark} />
    </Pressable>
  );
}

// Show notification banners even while the app is in the foreground.
configureNotificationHandler();

/**
 * Hold the splash while the six font faces load.
 *
 * Called at module scope, not in an effect, because by the time an effect
 * runs the splash may already have auto-hidden and the app would flash
 * system-font text before swapping to Sora/Inter. `.catch()` because on web
 * (and on a fast remount) this legitimately rejects, and it must never take
 * the app down.
 */
void SplashScreen.preventAutoHideAsync().catch(() => {});

/**
 * The app's typefaces: Sora for headings (matching dcsolarkc.com), Inter for
 * everything else. These six keys are exactly the family names in
 * `constants/theme.ts`'s `fonts` export — change one and you change both.
 *
 * There is deliberately NO global default font. RN has no cascade, so type
 * reaches screens only through `<AppText>` / the `components/ui` primitives;
 * a "default" would silently miss every plain `<Text>` still in the app and
 * we'd ship two typefaces on one screen without noticing.
 */
const FONT_FACES = {
  Sora_700Bold,
  Sora_800ExtraBold,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
};

// Light navigation theme (2026-12-07 cream palette, truck evergreen since 2026-12-08). Built on
// DefaultTheme; every colour below is ours. `card` is the tab bars and any
// bottom-tab header; the root Stack header is evergreen via `headerStyle`.
const appTheme = {
  ...DefaultTheme,
  dark: false,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.ocean,
    background: colors.surfaceAlt,
    card: colors.surface,
    text: colors.ink,
    border: colors.border,
  },
};

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(FONT_FACES);
  const segments = useSegments();
  const onTabs = segments[0] === '(tabs)';

  // A tapped notification — text, lead, task, job — opens the exact screen,
  // whether the app was open, in the background, or not running at all.
  // One router for every case: lib/notificationRouter.ts.
  useNotificationRouting();

  // A sales login lives in the CRM tab; any other path sends it back there.
  useSalesConfinement();

  // "Company numbers" home-screen widget: YTD revenue + company value from
  // QuickBooks, admins only (lib/financeWidget.ts).
  useFinanceWidgetSync();

  // Incoming calls: create the PushKit registry and listen for invites from
  // the very first render, not from Home — a VoIP push that wakes a
  // terminated app must find both already in place. See lib/voice.native.ts.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    prepareVoiceAtLaunch();
  }, []);

  // Phone reports (Developer Tools, 2026-10-08): which version this device
  // runs, and the problems it hits — uncaught errors and failed requests.
  useEffect(() => {
    installProblemCapture();
    reportAppOpen();
  }, []);

  /**
   * Fonts NEVER block the app.
   *
   * A crew member whose phone failed to decode a font file still has to be
   * able to clock in, so an error is treated exactly like success: hide the
   * splash and render. RN falls back to the system face for any `fontFamily`
   * it can't resolve, so the app looks plainer and works identically. The
   * error is not surfaced — there is nothing the person could do about it.
   */
  useEffect(() => {
    if (fontsLoaded || fontError) {
      void SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsLoaded, fontError]);

  return (
    /* Root for react-native-gesture-handler. Everything that uses a gesture
       — the media lightbox's pinch-zoom, any swipeable row — needs this
       ancestor, and it has to be the outermost view or gestures silently do
       nothing on Android. */
    <GestureHandlerRootView style={styles.root}>
      <ThemeProvider value={appTheme}>
        {/* Dark glyphs on the cream tabs; light over the evergreen Stack headers,
            the sign-in art and the call screen. Home's evergreen band mounts its
            own light StatusBar while focused (components/HomeHeader.tsx). */}
        <StatusBar style={onTabs ? 'dark' : 'light'} />
        {/* Floats above every screen — login, tabs, job detail — because losing
            signal matters wherever you happen to be standing. */}
        <SafeAreaView edges={['top']} style={styles.bannerLayer} pointerEvents="box-none">
          <ConnectionBanner />
        </SafeAreaView>
        {/* "Viewing as …" bar + Back to my view, above the app — only while a
            developer is viewing as someone (components/DevViewBanner.tsx). */}
        <DevViewFrame>
          <Stack
            screenOptions={{
              // Evergreen header, light title and plain back arrow (no
              // route-name label). Header buttons on it use textOnDark.
              headerStyle: { backgroundColor: colors.oliveGround },
              headerTintColor: colors.textOnDark,
              headerBackButtonDisplayMode: 'minimal',
              headerBackTitle: '',
              headerTitleStyle: { fontWeight: '700', color: colors.textOnDark },
              headerShadowVisible: false,
              contentStyle: { backgroundColor: colors.surfaceAlt },
              ...(Platform.OS === 'web' ? { headerLeft: () => <WebBackButton /> } : {}),
            }}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen
              name="set-password"
              options={{ headerShown: false, gestureEnabled: false }}
            />
            <Stack.Screen name="sign-up" options={{ headerShown: false }} />
            <Stack.Screen name="security" options={{ title: 'Security' }} />
            {/* Rep Settings screens (2026-10-06); /commission is also the admins' report. */}
            <Stack.Screen name="commission" options={{ title: 'Commission' }} />
            <Stack.Screen name="plans" options={{ title: 'Plans & prices' }} />
            <Stack.Screen name="saved-texts" options={{ title: 'Saved texts' }} />
            <Stack.Screen name="my-card" options={{ title: 'My business card' }} />
            {/* Paid marketing dashboard (2026-12-22) — admins + sales managers; the screen checks. */}
            <Stack.Screen name="marketing" options={{ title: 'Marketing' }} />
            <Stack.Screen name="do-not-disturb" options={{ title: 'Do not disturb' }} />
            <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
            {/* Every push this person was sent (2026-11-08). */}
            <Stack.Screen name="alerts" options={{ title: 'Alerts' }} />
            <Stack.Screen name="calling-check" options={{ title: 'Calling check' }} />
            <Stack.Screen name="lead-map" options={{ title: 'Lead map' }} />
            <Stack.Screen name="recents" options={{ title: 'Recent calls' }} />
            {/* Developer Tools (2026-10-08) — developers only; the screen checks. */}
            <Stack.Screen name="dev-tools" options={{ title: 'Developer Tools' }} />
            {/* Bulk lead assignment (2026-10-08) — sales manager + admins; the screen checks. */}
            <Stack.Screen name="assign-leads" options={{ title: 'Assign leads' }} />
            {/* Removed leads (2026-10-08) — admins restore or delete for good. */}
            <Stack.Screen name="removed-leads" options={{ title: 'Removed leads' }} />
            {/* Storm reports (2026-10-09) — hail that hit leads / customers. */}
            <Stack.Screen name="storm-reports/index" options={{ title: 'Storm reports' }} />
            <Stack.Screen name="storm-reports/[day]" options={{ title: 'Storm' }} />
            {/* QuickBooks connection (2026-10-14) — admins; Intuit redirects back here. */}
            <Stack.Screen name="quickbooks" options={{ title: 'QuickBooks' }} />
            {/* Books review (2026-10-14) — every expense's job + QuickBooks account before import. */}
            <Stack.Screen name="books-review" options={{ title: 'Review for QuickBooks' }} />
            <Stack.Screen name="resources/index" options={{ title: 'Sales resources' }} />
            <Stack.Screen name="resources/[id]" options={{ title: 'Sales resources' }} />
            {/* Public: where a customer lands from the Stripe card page (B2). */}
            <Stack.Screen name="card-saved" options={{ title: 'DC Solar', headerShown: false }} />
            {/* Public: an invited employee sets their password (employee invites). */}
            <Stack.Screen name="join" options={{ title: 'DC Solar', headerShown: false }} />
            {/* Public customer brochure (2026-10-07) — opened from a rep's text. */}
            <Stack.Screen name="brochure" options={{ title: 'DC Solar service plans', headerShown: false }} />
            <Stack.Screen name="customer" options={{ headerShown: false, gestureEnabled: false }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="job/[id]" options={{ title: 'Job' }} />
            {/* The phone app: a nested Tabs navigator. This header (title +
                back arrow) is the only one it shows; the tabs hide theirs. */}
            <Stack.Screen name="phone" options={{ title: 'Phone', headerShown: true, headerBackVisible: true }} />
            {/* One conversation / the recipient picker, pushed over the tabs
                the way a phone's Messages app does it. Titles are set by the
                screens (the person's name). */}
            <Stack.Screen name="messages/thread" options={{ title: 'Conversation' }} />
            <Stack.Screen name="messages/compose" options={{ title: 'New Message' }} />
            {/* The active-call screen. Full-bleed olive, no header. "Use the
                app" leaves it while the call carries on (lib/callSession.ts);
                the green bottom-right button comes back. */}
            <Stack.Screen
              name="call"
              options={{ headerShown: false, presentation: 'modal', gestureEnabled: false }}
            />
            <Stack.Screen name="leads/index" options={{ title: 'Sales Pipeline' }} />
            <Stack.Screen name="leads/[id]" options={{ title: 'Lead' }} />
            <Stack.Screen name="document-builder" options={{ title: 'New document' }} />
            <Stack.Screen name="job-editor" options={{ title: 'Project' }} />
            {/* 2026-09-12 overhaul: hub front pages (Human Resources, Systems
                Management) and the Gmail compose screen. */}
            <Stack.Screen name="hub/[key]" options={{ title: '' }} />
            <Stack.Screen name="inbox/compose" options={{ title: 'New Email' }} />
            {/* The voice assistant (build 43, 2026-12-07) — admins; the screen checks. */}
            <Stack.Screen name="assistant" options={{ title: 'Jarvis' }} />
            <Stack.Screen name="boardroom" options={{ title: 'Boardroom' }} />
            {/* Solar proposals (2026-12-14) — admins and sales; the screens check. */}
            <Stack.Screen name="solar/index" options={{ title: 'Solar proposals' }} />
            <Stack.Screen name="solar/[id]" options={{ title: 'Solar proposal' }} />
          </Stack>
          {/* Sales: the Keypad button + window, bottom-right on every screen; for
              anyone, the green way back to a live call (2026-10-09). */}
          <KeypadFab />
        </DevViewFrame>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  // Sits above the navigator without capturing touches, so the banner never
  // blocks the screen underneath it.
  bannerLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
  },
});
