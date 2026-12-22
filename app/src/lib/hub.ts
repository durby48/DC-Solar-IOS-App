/**
 * The app's navigation map, as data.
 *
 * 2026-09-12 OVERHAUL: five hubs. Home shows five hub tiles — CRM, Pipeline,
 * Operations, Human Resources, Systems Management — and each hub lists its
 * own entries (`app/hub/[key].tsx`, or a dedicated screen where one exists).
 * The Menu tab draws the same map as dense rows. The bottom tabs are Home ·
 * CRM · Pipeline · Operations · Menu.
 *
 * WHO SEES WHAT (2026-10-08): admin-only entries are hidden from crew
 * (`isVisibleFor` in `lib/adminGate.ts`; before this they were drawn locked).
 * The `gate` field decides which. RLS decides what any screen actually loads —
 * hiding a tile was never the security.
 *
 * `href` is typed as expo-router's `Href`, so a route that doesn't exist is a
 * compile error rather than a dead tap (`app.json` sets
 * `experiments.typedRoutes`).
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import type { Href } from 'expo-router';

import type { TileTone } from '@/components/ui';
import type { HubKey } from '@/constants/theme';

type IconName = keyof typeof Ionicons.glyphMap;

export type { HubKey };

/** Who an entry is for. `admin` = owner or operator (and developers); hidden from others. */
export type HubGate = 'all' | 'admin';

/**
 * Which live count rides on an entry, if any. The number itself is fetched by
 * the screen (Home and Menu both call `fetchUnreadCount`), because a count is
 * a query and this module is a map.
 */
export type HubBadge = 'unread';

export interface Hub {
  key: HubKey;
  title: string;
  /** One line under the title on the Home tile. */
  subtitle: string;
  icon: IconName;
  /** Where the Home tile goes. Hubs with one obvious screen go straight there. */
  href: Href;
  /** Whether the whole hub is an admin area. */
  gate: HubGate;
  /** The Home subtitle crew see, when theirs differs (only their entries show). */
  crewSubtitle?: string;
}

export interface HubItem {
  key: string;
  title: string;
  icon: IconName;
  href: Href;
  hub: HubKey;
  /** Icon / edge colour: an index into `accentCycle`, the brand olive, or a hub key. */
  tone: TileTone;
  gate: HubGate;
  badge?: HubBadge;
  /** One short line under the title inside the hub screen. */
  subtitle?: string;
}

/** The five hubs, in Home order. */
export const HUBS: readonly Hub[] = [
  {
    key: 'crm',
    title: 'CRM',
    subtitle: 'Customers, leads, email, phone',
    icon: 'briefcase',
    // The CRM tab: the workspace for admins, the hub list for everyone else.
    href: '/workspace',
    gate: 'all',
  },
  {
    key: 'pipeline',
    title: 'Pipeline',
    subtitle: 'Every job, stage by stage',
    icon: 'layers',
    href: '/pipeline',
    gate: 'all',
  },
  {
    key: 'operations',
    title: 'Operations',
    subtitle: 'Calendar and schedule',
    icon: 'calendar',
    href: '/calendar',
    gate: 'all',
  },
  {
    key: 'hr',
    title: 'Human Resources',
    subtitle: 'Hours, paystubs, time off, forms',
    icon: 'people-circle',
    href: '/hub/hr' as never,
    gate: 'all',
  },
  {
    key: 'systems',
    title: 'Systems Management',
    subtitle: 'Financials, security, inventory',
    icon: 'settings',
    href: '/hub/systems' as never,
    // Open to crew since 2026-10-08: Receipts, Inventory, Vehicle Checklist
    // and Security live here; the admin entries are hidden from them.
    gate: 'all',
    crewSubtitle: 'Receipts, inventory, checklist',
  },
];

export const HUB_ITEMS: readonly HubItem[] = [
  // ---- CRM ----
  { key: 'customers', title: 'Customers', icon: 'people', href: '/customers', hub: 'crm', tone: 'crm', gate: 'all', badge: 'unread', subtitle: 'Every customer record' },
  { key: 'my-card', title: 'My business card', icon: 'qr-code', href: '/my-card' as never, hub: 'crm', tone: 4, gate: 'all', subtitle: 'QR code and contact file to share' },
  { key: 'contacts', title: 'Contacts', icon: 'person-circle', href: '/phone/contacts' as never, hub: 'crm', tone: 'crm', gate: 'all', subtitle: 'Company directory' },
  { key: 'leads', title: 'Leads', icon: 'person-add', href: '/leads' as never, hub: 'crm', tone: 3, gate: 'admin', subtitle: 'New inquiries and projections' },
  { key: 'assign-leads', title: 'Assign leads', icon: 'people', href: '/assign-leads' as never, hub: 'crm', tone: 2, gate: 'admin', subtitle: 'Filter leads and hand them out' },
  { key: 'storm-reports', title: 'Storm reports', icon: 'thunderstorm', href: '/storm-reports' as never, hub: 'crm', tone: 2, gate: 'admin', subtitle: 'Hail that hit leads and customers' },
  { key: 'removed-leads', title: 'Removed leads', icon: 'trash', href: '/removed-leads' as never, hub: 'crm', tone: 6, gate: 'admin', subtitle: 'Restore or delete for good' },
  { key: 'sales-resources', title: 'Sales resources', icon: 'library', href: '/resources' as never, hub: 'crm', tone: 5, gate: 'admin', subtitle: 'Brochure, script, objections' },
  // Solar proposal tool (2026-12-14): design + price a system from a lead or
  // customer. Sales reps reach it from their CRM records (the route is in
  // lib/salesConfinement.ts); the tile is the admins' door.
  { key: 'solar', title: 'Solar proposals', icon: 'sunny', href: '/solar' as never, hub: 'crm', tone: 5, gate: 'admin', subtitle: 'Design and price a system' },
  { key: 'lead-map', title: 'Lead map', icon: 'map', href: '/lead-map' as never, hub: 'crm', tone: 1, gate: 'admin', subtitle: 'Every lead and customer, pinned' },
  { key: 'sales', title: 'Sales', icon: 'trending-up', href: '/sales', hub: 'crm', tone: 5, gate: 'admin', subtitle: 'Pipeline money and marketing' },
  // Paid marketing dashboard (2026-12-22): ad spend, impressions, CPM, cost per lead.
  // Sales managers reach it from their Settings (lib/salesConfinement.ts allows it for them).
  { key: 'marketing', title: 'Marketing', icon: 'megaphone', href: '/marketing' as never, hub: 'crm', tone: 3, gate: 'admin', subtitle: 'Ad spend, impressions, cost per lead' },
  { key: 'email', title: 'Email', icon: 'mail', href: '/inbox', hub: 'crm', tone: 3, gate: 'admin', subtitle: 'The business mailbox' },
  // href cast until the dev server regenerates typed routes for /phone.
  { key: 'phone', title: 'Phone', icon: 'call', href: '/phone' as never, hub: 'crm', tone: 7, gate: 'admin', badge: 'unread', subtitle: 'Texts, calls, contacts' },

  // ---- Pipeline ----
  { key: 'pipeline', title: 'Pipeline', icon: 'layers', href: '/pipeline', hub: 'pipeline', tone: 'pipeline', gate: 'all' },

  // ---- Operations ----
  { key: 'calendar', title: 'Calendar', icon: 'calendar', href: '/calendar', hub: 'operations', tone: 'operations', gate: 'all', subtitle: 'Week and month views' },

  // ---- Human Resources ----
  { key: 'hours', title: 'Hours', icon: 'time', href: '/hours', hub: 'hr', tone: 'hr', gate: 'all', subtitle: 'Your hours by pay period' },
  { key: 'paystubs', title: 'Paystubs', icon: 'cash', href: '/more/paystubs', hub: 'hr', tone: 6, gate: 'all' },
  { key: 'time-off', title: 'Time Off', icon: 'airplane', href: '/more/time-off', hub: 'hr', tone: 2, gate: 'all' },
  { key: 'cards', title: 'Trading Cards', icon: 'albums', href: '/cards', hub: 'hr', tone: 3, gate: 'all', subtitle: 'One pack per ten hours' },
  { key: 'employees', title: 'Employees', icon: 'id-card', href: '/more/employees', hub: 'hr', tone: 4, gate: 'admin' },
  // Everyone (2026-10-08): crew get the winners, read-only; admins the editor.
  { key: 'eom', title: 'Employee of the Month', icon: 'trophy', href: '/more/employee-of-month', hub: 'hr', tone: 5, gate: 'all' },
  // HR forms (2026-12-17): surveys and reviews to fill out; Devon and Isaiah
  // also get every form's results here (hr_form_viewers, not the admin gate).
  { key: 'forms', title: 'Forms', icon: 'document-text', href: '/forms' as never, hub: 'hr', tone: 1, gate: 'all', subtitle: 'Reviews and questions to fill out' },

  // ---- Systems Management ----
  { key: 'financials', title: 'Financials', icon: 'wallet', href: '/financials', hub: 'systems', tone: 'hr', gate: 'admin', subtitle: 'Live from QuickBooks' },
  { key: 'books-jobs', title: 'Expenses needing a job', icon: 'pricetags', href: '/books-jobs' as never, hub: 'systems', tone: 3, gate: 'admin', subtitle: 'Tag QuickBooks expenses to projects' },
  { key: 'books-review', title: 'Review for QuickBooks', icon: 'checkmark-done', href: '/books-review' as never, hub: 'systems', tone: 4, gate: 'admin', subtitle: 'Overhead, jobs and accounts' },
  { key: 'quickbooks', title: 'QuickBooks', icon: 'link', href: '/quickbooks' as never, hub: 'systems', tone: 5, gate: 'admin', subtitle: 'Connect the books' },
  { key: 'receipts', title: 'Receipts', icon: 'receipt', href: '/more/receipts', hub: 'systems', tone: 4, gate: 'all', subtitle: 'Upload and approve' },
  { key: 'inventory', title: 'Inventory', icon: 'cube', href: '/more/inventory', hub: 'systems', tone: 1, gate: 'all' },
  { key: 'checklist', title: 'Vehicle Checklist', icon: 'clipboard', href: '/more/checklist', hub: 'systems', tone: 2, gate: 'all' },
  { key: 'security', title: 'Security & 2FA', icon: 'shield-checkmark', href: '/security', hub: 'systems', tone: 'systems', gate: 'all' },
  { key: 'monitoring', title: 'Monitoring Logins', icon: 'pulse', href: '/more/monitoring', hub: 'systems', tone: 'systems', gate: 'admin' },
  { key: 'marketing-photos', title: 'Marketing Photos', icon: 'images', href: '/marketing-photos', hub: 'systems', tone: 6, gate: 'admin' },
  // The Boardroom (2026-12-13) replaced Jarvis here and on Home (admins): six
  // report-only AI agents brief Devon by voice every weekday at 6:45 AM.
  // /assistant (Jarvis) stays routable but is out of the menus.
  { key: 'boardroom', title: 'Boardroom', icon: 'people', href: '/boardroom' as never, hub: 'systems', tone: 7, gate: 'admin', subtitle: 'Your AI board — weekday 6:45 AM briefing' },
  { key: 'card-catalog', title: 'Card Catalog', icon: 'library', href: '/cards/catalog', hub: 'systems', tone: 3, gate: 'admin', subtitle: 'Sync jobs to cards' },
];

/**
 * In-app voice switch. 2026-12-07: Jarvis as a hand-off to the Claude app.
 * 2026-12-13: the BOARDROOM (app/boardroom.tsx, docs/BOARDROOM.md) — Devon
 * approved the Claude API for live follow-up questions there, with a monthly
 * cap. Controls the floating "Tell the board" mic, the Home row and the hub
 * entry (admins only).
 */
export const IN_APP_ASSISTANT_ENABLED = true;

/** The Boardroom entry, for the admin-only row on Home (name kept from the Jarvis era). */
export const ASSISTANT_ENTRY: HubItem = HUB_ITEMS.find((i) => i.key === 'boardroom')!;

/** One hub by key. */
export function hubFor(key: HubKey): Hub {
  const hub = HUBS.find((h) => h.key === key);
  if (!hub) throw new Error(`Unknown hub: ${key}`);
  return hub;
}

/** The entries of one hub, in declaration order — for EVERY role. */
export function itemsIn(hub: HubKey): HubItem[] {
  return HUB_ITEMS.filter((item) => item.hub === hub && (IN_APP_ASSISTANT_ENABLED || item.key !== 'boardroom'));
}

/** The whole map as (hub, items) pairs, in Home order — the Menu tab's shape. */
export function hubSections(): { hub: Hub; items: HubItem[] }[] {
  return HUBS.map((hub) => ({ hub, items: itemsIn(hub.key) }));
}
