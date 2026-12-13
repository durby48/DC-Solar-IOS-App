/**
 * ONE unread number (2026-12-13) — Devon: "It's difficult to clear the alerts
 * as they appear in multiple places in the app even if cleared in one place."
 *
 * THE NUMBER, for the signed-in person, from `my_unread()`
 * (supabase/migrations/2026-12-13_unified_unread.sql):
 *
 *     my unread Alerts  +  my unread texts that have no unread Alert of mine
 *
 * A text that pushed an alert counts once. Calls never count as texts.
 * Texts older than 30 days never count. Read state is PER PERSON: Devon
 * reading a thread does not clear it for Ken (`message_reads`).
 *
 * Every badge shows this one figure — the app icon, the bells (Home, CRM),
 * the CRM tab, the Home CRM tile, the Customers / Phone tiles, the Phone
 * section's Messages tab — through `useUnreadTotal()`. It is ONE shared
 * store: realtime on `notifications`, `message_reads` (both own rows only)
 * and new `messages`, a refresh on foreground / tab visible, and an
 * immediate refresh after anything here marks something read. Clear it
 * anywhere and every badge follows.
 *
 * READ ONLY WHAT WAS SEEN. `useCanMarkRead(focused)` is true only while the
 * screen is focused, the app is in the foreground and (web) the browser tab
 * is visible; components/comms/Conversation.tsx stamps a thread read only
 * then, and only up to the newest message it actually showed.
 *
 * Plain functions + `useSyncExternalStore` on purpose: React Compiler has
 * mis-compiled take-and-clear of module `let`s inside hooks before
 * (lib/notificationRouter.ts, 2026-11-08).
 */

import * as Notifications from 'expo-notifications';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

export interface UnreadText {
  id: string;
  customerId: string | null;
  contactId: string | null;
  leadId: string | null;
  /** The sender's number (E.164). */
  phone: string | null;
  createdAt: string;
  /** An unread alert of mine already counts this text. */
  covered: boolean;
}

export interface UnreadState {
  /** THE number every badge shows. */
  total: number;
  /** Unread Alerts rows. */
  alerts: number;
  /** My unread texts (newest first, ≤ 500). */
  texts: UnreadText[];
  /** Unread texts with no alert — the part of `total` the Alerts list can't show as rows. */
  uncoveredTexts: number;
}

const EMPTY: UnreadState = { total: 0, alerts: 0, texts: [], uncoveredTexts: 0 };

/** Same key as lib/comms.ts fetchThreads(): customer id, `contact:<id>`, `num:<E.164>`. */
export function threadKeyOf(text: Pick<UnreadText, 'customerId' | 'contactId' | 'phone'>): string {
  if (text.customerId) return text.customerId;
  if (text.contactId) return `contact:${text.contactId}`;
  return text.phone ? `num:${text.phone}` : 'num:unknown';
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

const store: { state: UnreadState } = { state: EMPTY };
const subscribers = new Set<() => void>();
const live: {
  users: number;
  channel: ReturnType<typeof supabase.channel> | null;
  appStateSub: { remove: () => void } | null;
  authSub: { unsubscribe: () => void } | null;
  unlistenVisible: (() => void) | null;
  seq: number;
  timer: ReturnType<typeof setTimeout> | null;
} = { users: 0, channel: null, appStateSub: null, authSub: null, unlistenVisible: null, seq: 0, timer: null };

function publish(next: UnreadState): void {
  const prev = store.state;
  const changed =
    prev.total !== next.total ||
    prev.alerts !== next.alerts ||
    prev.texts.length !== next.texts.length ||
    prev.texts.some((t, i) => t.id !== next.texts[i]?.id || t.covered !== next.texts[i]?.covered);
  // Same object while nothing changed, so every useSyncExternalStore reader
  // keeps a stable snapshot.
  if (changed) {
    store.state = next;
    for (const fn of subscribers) fn();
  }
  // The icon badge, also on the FIRST read (a push may have left it at a
  // number that was cleared on another device since).
  if (Platform.OS !== 'web' && iconBadge.last !== next.total) {
    iconBadge.last = next.total;
    void Notifications.setBadgeCountAsync(next.total).catch(() => {
      iconBadge.last = -1;
    });
  }
}

const iconBadge = { last: -1 };

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function parse(data: unknown): UnreadState | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const texts: UnreadText[] = (Array.isArray(d.texts) ? d.texts : [])
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({
      id: String(t.id),
      customerId: str(t.customer_id),
      contactId: str(t.contact_id),
      leadId: str(t.lead_id),
      phone: str(t.phone),
      createdAt: String(t.created_at ?? ''),
      covered: t.covered === true,
    }));
  const alerts = Number(d.alerts) || 0;
  const total = Number(d.total) || 0;
  return { total, alerts, texts, uncoveredTexts: Math.max(0, total - alerts) };
}

/** Read the number now. Never throws; keeps the last value on a failure. */
export async function refreshUnread(): Promise<UnreadState> {
  try {
    const { data: session } = await supabase.auth.getSession();
    if (!session.session) {
      publish(EMPTY);
      return EMPTY;
    }
    const { data, error } = await supabase.rpc('my_unread');
    const parsed = error ? null : parse(data);
    if (parsed) {
      publish(parsed);
      return parsed;
    }
    // The 2026-12-13 migration is not applied yet: alerts only, as before.
    const { count, error: countError } = await supabase
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .is('read_at', null);
    if (!countError && typeof count === 'number') {
      const next = { ...EMPTY, total: count, alerts: count };
      publish(next);
      return next;
    }
  } catch {
    // Keep the last value; the next refresh tries again.
  }
  return store.state;
}

/** Coalesced refresh — a burst of realtime events costs one read. */
export function scheduleUnreadRefresh(delayMs = 600): void {
  if (live.timer) clearTimeout(live.timer);
  live.timer = setTimeout(() => {
    live.timer = null;
    void refreshUnread();
  }, delayMs);
}

function subscribeLive(): void {
  if (live.channel) {
    void supabase.removeChannel(live.channel);
    live.channel = null;
  }
  live.seq += 1;
  try {
    // RLS limits notifications / message_reads to this person's own rows,
    // and messages to the texts they may see.
    const bump = () => scheduleUnreadRefresh();
    const next = supabase
      .channel(`unread-${live.seq}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, bump)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reads' }, bump)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, bump);
    next.subscribe();
    live.channel = next;
  } catch {
    // No live updates: foreground refreshes still cover it.
  }
}

function start(): void {
  live.users += 1;
  if (live.users > 1) return;
  void refreshUnread();
  subscribeLive();
  live.appStateSub = AppState.addEventListener('change', (state) => {
    if (state === 'active') void refreshUnread();
  });
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshUnread();
    };
    document.addEventListener('visibilitychange', onVisible);
    live.unlistenVisible = () => document.removeEventListener('visibilitychange', onVisible);
  }
  const { data } = supabase.auth.onAuthStateChange(() => {
    subscribeLive();
    void refreshUnread();
  });
  live.authSub = data.subscription;
}

function stop(): void {
  live.users -= 1;
  if (live.users > 0) return;
  live.appStateSub?.remove();
  live.appStateSub = null;
  live.unlistenVisible?.();
  live.unlistenVisible = null;
  live.authSub?.unsubscribe();
  live.authSub = null;
  if (live.channel) void supabase.removeChannel(live.channel);
  live.channel = null;
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

function snapshot(): UnreadState {
  return store.state;
}

/** The whole live unread state (texts per thread included). */
export function useUnread(): UnreadState {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    start();
    return stop;
  }, []);
  return state;
}

/** THE number — every badge in the app. */
export function useUnreadTotal(): number {
  return useUnread().total;
}

/** Unread texts per customer id, for the Customers list's dots. */
export function useUnreadByCustomer(): Map<string, number> {
  const { texts } = useUnread();
  return useMemo(() => {
    const map = new Map<string, number>();
    for (const t of texts) if (t.customerId) map.set(t.customerId, (map.get(t.customerId) ?? 0) + 1);
    return map;
  }, [texts]);
}

/** Unread texts per inbox thread key (see threadKeyOf), fresh from the server. */
export async function fetchUnreadByThread(): Promise<Map<string, number>> {
  const state = await refreshUnread();
  const map = new Map<string, number>();
  for (const t of state.texts) {
    const key = threadKeyOf(t);
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Marking
// ---------------------------------------------------------------------------

export interface ThreadRef {
  customerId?: string | null;
  contactId?: string | null;
  leadId?: string | null;
  phone?: string | null;
  /** The newest message the screen showed; later arrivals stay unread. */
  through?: string | null;
}

/**
 * I have SEEN this thread: its texts (up to `through`) are read for me, and
 * so are my text / call alerts about it. Silent on failure — a failed stamp
 * must never interrupt reading. Falls back to the old company-wide stamp if
 * the 2026-12-13 migration is not applied yet.
 */
export async function markThreadSeen(ref: ThreadRef): Promise<boolean> {
  const customerId = ref.customerId ?? null;
  const contactId = ref.contactId ?? null;
  const leadId = ref.leadId ?? null;
  const phone = ref.phone ?? null;
  if (!customerId && !contactId && !leadId && !phone) return false;
  try {
    const { error } = await supabase.rpc('mark_thread_read', {
      p_customer_id: customerId,
      p_contact_id: contactId,
      p_lead_id: leadId,
      p_phone: phone,
      p_through: ref.through ?? null,
    });
    if (error) {
      if (customerId || phone) {
        await supabase.rpc('mark_messages_read', {
          p_customer_id: customerId,
          p_phone: customerId ? null : phone,
        });
      }
      return false;
    }
    return true;
  } catch {
    return false;
  } finally {
    void refreshUnread();
  }
}

/** Mark Alerts read (or unread). A text alert carries its text with it. */
export async function setAlertsRead(ids: string[], read = true): Promise<boolean> {
  if (ids.length === 0) return true;
  try {
    let { error } = await supabase.rpc('set_alerts_read', { p_ids: ids, p_read: read });
    if (error && read) {
      ({ error } = await supabase.rpc('mark_notifications_read', { p_ids: ids }));
    }
    return !error;
  } catch {
    return false;
  } finally {
    void refreshUnread();
  }
}

/** Everything of mine: every alert and every text that counts. */
export async function markAllRead(): Promise<boolean> {
  try {
    let { error } = await supabase.rpc('mark_all_read');
    if (error) ({ error } = await supabase.rpc('mark_notifications_read', { p_ids: null }));
    return !error;
  } catch {
    return false;
  } finally {
    void refreshUnread();
  }
}

/** Recents is on screen: my missed-call alerts are seen. */
export async function markCallAlertsRead(): Promise<void> {
  try {
    await supabase.rpc('mark_call_alerts_read');
  } catch {
    // Next look tries again.
  } finally {
    void refreshUnread();
  }
}

// ---------------------------------------------------------------------------
// "Is the person actually looking?"
// ---------------------------------------------------------------------------

function appVisibleNow(): boolean {
  if (Platform.OS === 'web') {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }
  return AppState.currentState === 'active';
}

function subscribeVisibility(fn: () => void): () => void {
  const sub = AppState.addEventListener('change', fn);
  let off: (() => void) | null = null;
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', fn);
    off = () => document.removeEventListener('visibilitychange', fn);
  }
  return () => {
    sub.remove();
    off?.();
  };
}

/** True while the app is foregrounded and (web) the browser tab is visible. */
export function useAppVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, appVisibleNow, appVisibleNow);
}

/** True only while `focused` AND the app / tab is visible — the moment a read counts. */
export function useCanMarkRead(focused: boolean): boolean {
  const visible = useAppVisible();
  return focused && visible;
}
