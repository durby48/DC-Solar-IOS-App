/**
 * Alerts (2026-11-08) — the in-app list of every push this person was sent.
 *
 * The `notify` edge function writes one `notifications` row per recipient
 * for every push it sends (and for people with no registered phone, so the
 * web and permission-less phones see them too). RLS: you read and mark only
 * your own rows (supabase/migrations/2026-11-08_notifications_overhaul.sql).
 *
 * The unread count (2026-12-13) is lib/unread.ts — ONE number for the bells,
 * every tab / tile badge and the app icon: unread alerts + unread texts no
 * alert already counts. `useUnreadAlerts` / `refreshUnreadAlerts` are kept
 * as names for the callers that already use them.
 */

import { parseNotificationTarget, type NotificationTarget } from '@/lib/notificationTargets';
import { supabase } from '@/lib/supabase';
import { markAllRead, refreshUnread, setAlertsRead, useUnreadTotal } from '@/lib/unread';

export interface AlertRow {
  id: string;
  title: string;
  body: string;
  target: NotificationTarget | null;
  source: string | null;
  createdAt: string;
  readAt: string | null;
}

export async function fetchAlerts(limit = 100): Promise<{ status: 'ok'; alerts: AlertRow[] } | { status: 'error'; message: string }> {
  try {
    const { data, error } = await supabase
      .from('notifications')
      .select('id, title, body, target, source, created_at, read_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) return { status: 'error', message: error.message };
    return {
      status: 'ok',
      alerts: ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ''),
        body: String(r.body ?? ''),
        target: parseNotificationTarget(r.target),
        source: (r.source as string | null) ?? null,
        createdAt: String(r.created_at),
        readAt: (r.read_at as string | null) ?? null,
      })),
    };
  } catch (e) {
    return { status: 'error', message: e instanceof Error ? e.message : 'Could not load alerts' };
  }
}

/**
 * Mark some (ids) or all (null) of my alerts read. Marking all also clears
 * my unread texts — "Mark all read" must empty the badge it sits under.
 */
export async function markAlertsRead(ids: string[] | null): Promise<boolean> {
  return ids === null ? markAllRead() : setAlertsRead(ids, true);
}

/** Put alerts back to unread (their texts too). */
export async function markAlertsUnread(ids: string[]): Promise<boolean> {
  return setAlertsRead(ids, false);
}

export async function refreshUnreadAlerts(): Promise<void> {
  await refreshUnread();
}

/** The live unread number (shared by every bell and badge — lib/unread.ts). */
export function useUnreadAlerts(): number {
  return useUnreadTotal();
}
