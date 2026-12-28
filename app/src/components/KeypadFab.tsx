import Ionicons from '@expo/vector-icons/Ionicons';
import { router, useGlobalSearchParams, usePathname } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AssistantMic } from '@/components/assistant/AssistantMic';
import { IN_APP_ASSISTANT_ENABLED } from '@/lib/hub';
import { DialerWindow, LIVE_GREEN } from '@/components/phone/DialerWindow';
import { tabBarHeight } from '@/constants/layout';
import { colors } from '@/constants/theme';
import type { AssistantContext } from '@/lib/assistant';
import { setAssistantContext, useAssistantCallGuard } from '@/lib/assistantSession';
import { isLive, useCallSession } from '@/lib/callSession';
import { formatDuration, useCommsRealtime } from '@/lib/comms';
import { closeDialer, openDialer, refreshMissedCalls, useDialerWindow } from '@/lib/dialerWindow';
import { useRoleGate } from '@/lib/role';

/**
 * The Keypad button (2026-10-09, Carson) — round, BOTTOM-RIGHT on every sales
 * screen (it started top-right the same day). It opens the keypad WINDOW
 * (components/phone/DialerWindow: Keypad + Recents tabs) over the screen you
 * are on, and carries a red badge for missed calls you have not looked at.
 *
 * DURING A CALL it turns green with the timer — for anyone, not only sales —
 * and brings the call screen back: the call keeps going while you use the
 * app (lib/callSession.ts).
 *
 * Where it sits: above the tab bar on tab screens, above the bottom bar on
 * Assign leads, above the Lead map's pin card (useKeypadLift), otherwise just
 * above the bottom edge. Hidden on the call
 * screen, the public pages and — on a phone-sized screen — inside a CRM
 * message thread, where it would cover the composer (Conversation hides it).
 *
 * THE FAB STACK (build 43, 2026-12-07): admins also get the press-and-hold
 * MIC (components/assistant/AssistantMic; "Tell the board" since 2026-12-13 —
 * saves what he says as a Boardroom memory or a task) in the same corner —
 * one slot above the keypad button when that shows. The mic hides while a
 * call is live (Twilio owns the audio; `useAssistantCallGuard` also stops any
 * listening / speaking the moment one starts) and on the assistant screen
 * itself. This component also tells the assistant which record is open
 * (`setAssistantContext`, from the route: /crm/<id>, /leads/<id>, /job/<id>,
 * /workspace?open=customer:<id>|lead:<id>).
 */

const HIDDEN = ['/keypad', '/call', '/brochure', '/join', '/card-saved', '/set-password', '/sign-up'];
/** Routes inside app/(tabs): the tab bar (constants/layout) is under them. So is the Phone section's own bar (/phone/…). */
const TAB_ROUTES = ['/', '/workspace', '/schedule', '/calendar', '/map', '/settings', '/more', '/pipeline', '/customers'];
/** Screens with their own bar along the bottom: sit above it. */
const BOTTOM_BARS: Record<string, number> = { '/assign-leads': 64 };
/** Where the mic steps aside: screens with their own (Jarvis, the Boardroom's reply mic). */
const MIC_HIDDEN = ['/assistant', '/boardroom'];
const SIZE = 52;

/** Which record the current route has open, for "this customer" / "this job". */
function contextFromRoute(pathname: string, params: Record<string, string | string[] | undefined>): AssistantContext {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const id = one(params.id);
  const ctx: AssistantContext = { route: pathname };
  if (id && pathname.startsWith('/crm/') && pathname !== '/crm/import' && pathname !== '/crm/settings' && pathname !== '/crm/inbox') ctx.customerId = id;
  else if (id && pathname.startsWith('/leads/')) ctx.leadId = id;
  else if (id && pathname.startsWith('/job/')) ctx.jobId = id;
  const open = one(params.open);
  if (open?.startsWith('customer:')) ctx.customerId = open.slice(9);
  else if (open?.startsWith('lead:')) ctx.leadId = open.slice(5);
  return ctx;
}

export function KeypadFab() {
  const gate = useRoleGate();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const insets = useSafeAreaInsets();
  const { open, missed, hidden, lift } = useDialerWindow();
  const session = useCallSession();
  const live = isLive(session);
  useAssistantCallGuard();
  const isSales = gate.phase === 'ready' && gate.role?.isSales === true;
  const isAdmin = gate.phase === 'ready' && gate.role?.isAdmin === true;

  const routeContext = contextFromRoute(pathname, params);
  const ctxKey = `${routeContext.route}|${routeContext.customerId ?? ''}|${routeContext.leadId ?? ''}|${routeContext.jobId ?? ''}`;
  useEffect(() => {
    if (!isAdmin) return;
    const [route, customerId, leadId, jobId] = ctxKey.split('|');
    setAssistantContext({ route, customerId: customerId || null, leadId: leadId || null, jobId: jobId || null });
  }, [ctxKey, isAdmin]);

  // Leaving a screen closes the window (a tab change, a back gesture).
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current !== pathname) closeDialer();
    lastPath.current = pathname;
  }, [pathname]);

  if (gate.phase !== 'ready' || !gate.role) return null;
  if (HIDDEN.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;
  const showKeypad = (isSales || live) && !(hidden && !open);
  const showMic = IN_APP_ASSISTANT_ENABLED && isAdmin && !live && !hidden && !MIC_HIDDEN.includes(pathname);
  if (!showKeypad && !showMic) return null;

  const bottom =
    (TAB_ROUTES.includes(pathname) || pathname.startsWith('/phone') ? tabBarHeight(insets.bottom) : insets.bottom + (BOTTOM_BARS[pathname] ?? 0)) + 14 + lift;
  // The mic sits one slot above the keypad button when that shows.
  const micBottom = showKeypad ? bottom + SIZE + 12 : bottom;

  return (
    <>
      {isSales ? <MissedCallWatcher pathname={pathname} /> : null}
      {isSales ? <DialerWindow anchorBottom={(showMic ? micBottom : bottom) + SIZE + 12} /> : null}
      {showMic && !open ? <AssistantMic bottom={micBottom} size={SIZE} /> : null}
      {showKeypad ? (
      <View pointerEvents="box-none" style={[styles.layer, { bottom }]}>
        {live && session ? (
          <Pressable
            onPress={() => {
              closeDialer();
              router.push('/call' as never);
            }}
            accessibilityRole="button"
            accessibilityLabel="Back to the call"
            style={({ pressed }) => [styles.liveButton, pressed && styles.pressed]}>
            <Ionicons name="call" size={18} color="#fff" />
            <LiveTime startedAt={session.state === 'active' ? session.startedAt : null} />
          </Pressable>
        ) : (
          <Pressable
            onPress={() => (open ? closeDialer() : openDialer())}
            accessibilityRole="button"
            accessibilityLabel={open ? 'Close the keypad' : missed > 0 ? `Open the keypad, ${missed} missed calls` : 'Open the keypad'}
            hitSlop={6}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
            <Ionicons name={open ? 'close' : 'keypad'} size={22} color={colors.textOnAction} />
            {missed > 0 && !open ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{missed > 99 ? '99+' : missed}</Text>
              </View>
            ) : null}
          </Pressable>
        )}
      </View>
      ) : null}
    </>
  );
}

function LiveTime({ startedAt }: { startedAt: number | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <Text style={styles.liveText}>
      {startedAt === null ? 'Calling…' : formatDuration(Math.max(0, Math.round((now - startedAt) / 1000)))}
    </Text>
  );
}

/** Keeps the missed-call badge current: on each screen, every minute, and when a call row changes. */
function MissedCallWatcher({ pathname }: { pathname: string }) {
  useEffect(() => {
    void refreshMissedCalls();
  }, [pathname]);
  useEffect(() => {
    const id = setInterval(() => void refreshMissedCalls(), 60_000);
    return () => clearInterval(id);
  }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useCommsRealtime(
    useCallback(() => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void refreshMissedCalls(), 2000);
    }, []),
  );
  return null;
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', right: 16, zIndex: 150 },
  button: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sun,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.danger,
    borderWidth: 2,
    borderColor: colors.surfaceAlt,
  },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  liveButton: {
    height: SIZE,
    minWidth: SIZE,
    borderRadius: SIZE / 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 16,
    backgroundColor: LIVE_GREEN,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 8,
  },
  liveText: { color: '#fff', fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.7 },
});
