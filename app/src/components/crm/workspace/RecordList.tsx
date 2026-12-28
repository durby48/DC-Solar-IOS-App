import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AlertsBell } from '@/components/AlertsBell';
import { CustomerAvatar } from '@/components/CustomerAvatar';
import { EditorSheet } from '@/components/contacts/EditorSheet';
import { SheetRow, TOUCH, useKeyboardHeight } from '@/components/crm/workspace/RecordActions';
import { TagPills } from '@/components/crm/workspace/TagPills';
import { tabBarHeight } from '@/constants/layout';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import { tagsOf } from '@/lib/crmTags';
import { LEAD_STATUS_LABEL, type RecordFilter, type WorkspaceRecord } from '@/lib/crmWorkspace';
import { type LeadStatus } from '@/lib/sales';
import { useKeypadLift } from '@/lib/dialerWindow';

/**
 * Where they stand, on the row's second line (2026-12-28): a lead's status, a
 * customer's job stage. A dot and plain words, so it never reads as a third tag.
 */
const LEAD_DOT: Record<LeadStatus, string> = {
  new: colors.sun,
  contacted: colors.gold,
  interested: colors.sage,
  scheduled: colors.olive,
  visit_done: colors.olive,
  estimating: colors.oliveMid,
  won: colors.oliveDeep,
  lost: colors.danger,
};
function statusOf(r: WorkspaceRecord, salesView: boolean): { label: string; dot: string } {
  if (r.kind === 'lead') {
    const status = r.lead?.status ?? 'new';
    // Reps call an untouched lead a Prospect, as the right column does.
    const label = status === 'new' ? (salesView ? 'Prospect' : 'New') : (LEAD_STATUS_LABEL[status] ?? status);
    return { label, dot: LEAD_DOT[status] ?? colors.sage };
  }
  if (r.currentJob) {
    const unpaid = r.serviceStatus === 'unpaid' ? ' · Not paid' : '';
    return {
      label: `${r.currentJob.stage ?? 'No stage'}${unpaid}`,
      dot: r.currentJob.stage === 'Complete' ? colors.oliveDeep : colors.sage,
    };
  }
  if (r.referral) return { label: r.customer?.business_name ?? 'Referral partner', dot: colors.sage };
  return { label: 'No jobs yet', dot: colors.borderStrong };
}

/**
 * The left column: everyone, most recent contact first, with search and a
 * Customers / Leads lens. One row per relationship — a customer or a lead —
 * and since 2026-12-28 (Devon) the same five things on every row: the name,
 * who it is assigned to, the status, and the two tags (lib/crmTags.ts). When
 * you last spoke, unread texts and STOP stay in the corner.
 *
 * Pattern: Chatwoot's conversation list (recency-ordered, unread state on the
 * row, search on top) applied to records rather than conversations, because
 * in DC Solar the durable thing is the customer, not the thread.
 *
 * A fourth lens, Tasks, swaps the record list for `tasksPane` (the bucketed
 * follow-up list) under the same search box; its chip carries the number of
 * tasks overdue or due today.
 *
 * Desktop (Phase 8): the selected row carries a left accent bar and a white
 * ground — Chatwoot's active-conversation treatment, where a tint alone was
 * invisible on this palette. `/` focuses the search box from anywhere on the
 * page; ↑ / ↓ in it move the selection, Enter opens the top match, Esc
 * clears. All web-only listeners, no-ops on a phone.
 *
 * A fifth lens, Jobs (2026-09-12), keeps this list as it is and asks the
 * workspace to swap its centre and detail columns for the Pipeline's
 * stage-column board.
 *
 * COLOURS (2026-12-28): the head is the truck's evergreen with the selected
 * lens in gold; rows sit on cream, the open one on white with a gold edge.
 *
 * SALES VIEW (2026-10-05, `salesView`): a sales rep's lenses are All ·
 * Prospects (leads nobody has contacted) · Leads (contacted onward) ·
 * Customers · Tasks; no Jobs lens. The add button reads "New prospect". Sign
 * out and Security live on the Sales Home (2026-10-06), not here.
 *
 * PHONE (`compact`, 2026-12-07): the search box moves to the BOTTOM, where
 * a thumb reaches it, beside 44 pt filter / new / import buttons; the top
 * keeps three lens chips plus "More" (a sheet with the rest). Rows swipe
 * left for Call · Text · Contacted (native only; the web keeps plain rows).
 */

export type ListMode = RecordFilter | 'tasks' | 'jobs';

/** One lens chip, drawn on the evergreen head: gold when it is the one showing. */
function LensChip({
  label,
  selected,
  onPress,
  attention = false,
  large = false,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  /** Unselected but wants a look: the Tasks chip with something due. */
  attention?: boolean;
  /** Phone: 44 pt tall. */
  large?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.lens,
        large && styles.lensLarge,
        attention && styles.lensAttention,
        selected && styles.lensOn,
        pressed && styles.pressed,
      ]}>
      <Text style={[styles.lensText, attention && styles.lensTextAttention, selected && styles.lensTextOn]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function relativeTime(iso: string | null): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 90) return 'now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(then).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function RecordList({
  records,
  total,
  selectedKey,
  onSelect,
  search,
  onSearch,
  kind,
  onKind,
  onNewLead,
  taskBadge = 0,
  tasksPane,
  jobsLens = false,
  jobCount,
  salesView = false,
  onImport,
  onMap,
  onFilter,
  filterCount = 0,
  replaceList,
  ownerOf,
  unassignedCount,
  listHeader,
  compact = false,
  onCallRecord,
  onTextRecord,
  onMarkContacted,
  notice = null,
}: {
  records: WorkspaceRecord[];
  /** `prospects` / `working` split `leads` for the sales view. */
  total: { customers: number; leads: number; prospects: number; working: number; notInterested: number; referral: number; coldCalls: number };
  selectedKey: string | null;
  onSelect: (record: WorkspaceRecord) => void;
  search: string;
  onSearch: (next: string) => void;
  kind: ListMode;
  onKind: (next: ListMode) => void;
  onNewLead?: () => void;
  /** Open tasks overdue or due today — shown on the Tasks chip. */
  taskBadge?: number;
  /** Rendered in place of the record list while `kind === 'tasks'`. */
  tasksPane?: ReactNode;
  /** Offer the Jobs lens (the workspace renders the board itself). */
  jobsLens?: boolean;
  /** Open (not Complete) projects, for the Jobs chip. Omitted until known. */
  jobCount?: number;
  /** The sales rep's lenses and wording (see the header comment). */
  salesView?: boolean;
  /** Admins: the Import leads button beside New lead (2026-10-07). */
  onImport?: () => void;
  /** The Lead map button (2026-10-07), for reps and admins. */
  onMap?: () => void;
  /** The Filter & sort button (2026-10-07); `filterCount` badges it. */
  onFilter?: () => void;
  filterCount?: number;
  /** Shown in place of the list (the open Filter & sort panel). */
  replaceList?: ReactNode;
  /**
   * Admins + sales managers: who the record is assigned to ("Jamie",
   * "Unassigned"). null = nobody to name (a customer with no rep).
   */
  ownerOf?: (record: WorkspaceRecord) => { label: string; assigned: boolean } | null;
  /** Admins: leads nobody has been given — shows the Unassigned lens. */
  unassignedCount?: number;
  /** Shown above the list (the Unassigned lens's bulk-assign bar). */
  listHeader?: ReactNode;
  /** Phone layout (see the header comment). */
  compact?: boolean;
  /** Row swipe actions (phone). */
  onCallRecord?: (record: WorkspaceRecord) => void;
  onTextRecord?: (record: WorkspaceRecord) => void;
  /** Leads still at New: mark them Contacted. */
  onMarkContacted?: (record: WorkspaceRecord) => void;
  /** A one-line result from a swipe action. */
  notice?: string | null;
}) {
  const searchRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<WorkspaceRecord>>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  // Phone: the bottom search row sits on the tab bar; when the keyboard is
  // up, lift it by the part of the keyboard that is above the tab bar.
  const keyboardLift = compact && keyboard > 0 ? Math.max(0, keyboard - tabBarHeight(insets.bottom)) : 0;
  // Sales: the keypad button sits bottom-right; keep it off the search row.
  useKeypadLift(compact && salesView && keyboard === 0 ? 56 : 0);
  const swipeable = compact && Platform.OS !== 'web' && Boolean(onCallRecord || onTextRecord || onMarkContacted);

  // "/" anywhere on the page → the search box (web only).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const step = (delta: 1 | -1) => {
    if (records.length === 0) return;
    const index = records.findIndex((r) => r.key === selectedKey);
    const next = index === -1 ? (delta === 1 ? 0 : records.length - 1) : Math.min(records.length - 1, Math.max(0, index + delta));
    onSelect(records[next]);
    try {
      listRef.current?.scrollToIndex({ index: next, viewPosition: 0.5, animated: false });
    } catch {
      // A row not yet measured: FlatList throws, the selection still moved.
    }
  };

  const onSearchKey = (key: string) => {
    if (key === 'ArrowDown') step(1);
    else if (key === 'ArrowUp') step(-1);
    else if (key === 'Enter') {
      if (records[0] && !records.some((r) => r.key === selectedKey)) onSelect(records[0]);
    } else if (key === 'Escape') {
      onSearch('');
      searchRef.current?.blur();
    }
  };

  const renderRow = ({ item }: { item: WorkspaceRecord }) => {
    const row = renderRowBody(item);
    if (!swipeable) return row;
    return (
      <ReanimatedSwipeable
        friction={1.6}
        rightThreshold={40}
        overshootRight={false}
        renderRightActions={(_progress, _translation, methods) => rowActions(item, methods)}>
        {row}
      </ReanimatedSwipeable>
    );
  };

  const rowActions = (item: WorkspaceRecord, methods: SwipeableMethods) => {
    const run = (fn?: (r: WorkspaceRecord) => void) => () => {
      methods.close();
      fn?.(item);
    };
    const canContact = item.kind === 'lead' && item.lead?.status === 'new' && Boolean(onMarkContacted);
    return (
      <View style={styles.swipeActions}>
        {onCallRecord && item.phoneE164 ? (
          <Pressable onPress={run(onCallRecord)} accessibilityLabel={`Call ${item.name}`} style={[styles.swipeAction, styles.swipeCall]}>
            <Ionicons name="call" size={20} color={colors.textOnAction} />
            <Text style={[styles.swipeText, styles.swipeTextOnAction]}>Call</Text>
          </Pressable>
        ) : null}
        {onTextRecord && item.phoneE164 ? (
          <Pressable onPress={run(onTextRecord)} accessibilityLabel={`Text ${item.name}`} style={[styles.swipeAction, styles.swipeTextBg]}>
            <Ionicons name="chatbubble-ellipses" size={20} color={colors.textInverse} />
            <Text style={[styles.swipeText, styles.swipeTextDark]}>Text</Text>
          </Pressable>
        ) : null}
        {canContact ? (
          <Pressable onPress={run(onMarkContacted)} accessibilityLabel={`Mark ${item.name} contacted`} style={[styles.swipeAction, styles.swipeContacted]}>
            <Ionicons name="checkmark-done" size={20} color={colors.textInverse} />
            <Text style={[styles.swipeText, styles.swipeTextDark]}>Contacted</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const renderRowBody = (item: WorkspaceRecord) => {
    const selected = item.key === selectedKey;
    const unread = item.unread > 0;
    const owner = ownerOf?.(item) ?? null;
    const status = statusOf(item, salesView);
    return (
      <Pressable
        onPress={() => onSelect(item)}
        style={({ pressed }) => [styles.row, swipeable && styles.rowOpaque, selected && styles.rowSelected, pressed && styles.rowPressed]}>
        <View style={[styles.accent, selected && styles.accentSelected]} />
        <CustomerAvatar customer={{ id: item.id, name: item.name }} size={36} url={null} brand />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text style={[styles.name, unread && styles.nameUnread]} numberOfLines={1}>
              {item.name}
            </Text>
            {item.optedOut ? (
              <View style={styles.stopPill}>
                <Text style={styles.stopPillText}>STOP</Text>
              </View>
            ) : null}
            {unread ? (
              <View style={styles.unreadPill}>
                <Text style={styles.unreadPillText}>{item.unread}</Text>
              </View>
            ) : null}
            <Text style={styles.time}>{relativeTime(item.lastActivityAt)}</Text>
          </View>
          <View style={styles.rowMiddle}>
            {owner ? (
              <Text style={[styles.owner, !owner.assigned && styles.ownerNobody]} numberOfLines={1}>
                {owner.label}
              </Text>
            ) : null}
            <View style={[styles.statusDot, { backgroundColor: status.dot }]} />
            <Text style={styles.status} numberOfLines={1}>
              {status.label}
            </Text>
          </View>
          <TagPills {...tagsOf(item)} />
        </View>
      </Pressable>
    );
  };

  const searchRow = (
      <View style={[styles.searchRow, compact && styles.searchRowCompact]}>
        <Ionicons name="search" size={18} color={colors.inkSoft} />
        <TextInput
          ref={searchRef}
          value={search}
          onChangeText={onSearch}
          onKeyPress={(e) => onSearchKey(e.nativeEvent.key)}
          placeholder={
            kind === 'tasks' ? 'Search tasks' : kind === 'jobs' ? 'Search the board' : compact ? 'Search' : 'Search name, phone, address, job #'
          }
          placeholderTextColor={colors.inkSoft}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {search ? (
          <Pressable onPress={() => onSearch('')} hitSlop={12} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.inkSoft} />
          </Pressable>
        ) : Platform.OS === 'web' ? (
          <Text style={styles.kbd}>/</Text>
        ) : null}
        {/* CRM alerts on the phone (2026-11-08): texts, leads, tasks, emails. */}
        {compact ? null : <AlertsBell color={crmBrand.fg} size={21} />}
        {onNewLead ? (
          <Pressable
            onPress={onNewLead}
            hitSlop={6}
            accessibilityLabel={salesView ? 'New prospect' : 'New lead'}
            style={({ pressed }) => [styles.newLead, compact && styles.roundLarge, pressed && styles.pressed]}>
            <Ionicons name="person-add-outline" size={19} color={crmBrand.fg} />
          </Pressable>
        ) : null}
        {onFilter ? (
          <Pressable
            onPress={onFilter}
            hitSlop={6}
            accessibilityLabel={filterCount ? `Filter and sort, ${filterCount} on` : 'Filter and sort'}
            style={({ pressed }) => [styles.newLead, compact && styles.roundLarge, filterCount > 0 && styles.filterOn, pressed && styles.pressed]}>
            <Ionicons name="options-outline" size={19} color={filterCount > 0 ? colors.textOnAction : crmBrand.fg} />
            {filterCount > 0 ? <Text style={styles.filterBadge}>{filterCount}</Text> : null}
          </Pressable>
        ) : null}
        {onImport ? (
          <Pressable
            onPress={onImport}
            hitSlop={6}
            accessibilityLabel="Import leads"
            style={({ pressed }) => [styles.newLead, compact && styles.roundLarge, pressed && styles.pressed]}>
            <Ionicons name="cloud-upload-outline" size={19} color={crmBrand.fg} />
          </Pressable>
        ) : null}
      </View>
  );

  // Every lens this person has, in order — the wide row draws them all; the
  // phone shows the first three and puts the rest in the More sheet.
  const lensList: { key: ListMode; label: string; attention?: boolean }[] = [
    { key: 'all', label: `All ${total.customers + total.leads + total.coldCalls + total.referral}` },
    ...(salesView
      ? [
          { key: 'prospect' as ListMode, label: `Prospects ${total.prospects}` },
          { key: 'working' as ListMode, label: `Leads ${total.working}` },
          { key: 'customer' as ListMode, label: `Customers ${total.customers}` },
        ]
      : [
          { key: 'customer' as ListMode, label: `Customers ${total.customers}` },
          { key: 'lead' as ListMode, label: `Leads ${total.leads}` },
          ...(total.coldCalls > 0 || kind === 'cold_call'
            ? [{ key: 'cold_call' as ListMode, label: `Cold calls ${total.coldCalls}` }]
            : []),
        ]),
    ...(unassignedCount !== undefined && (unassignedCount > 0 || kind === 'unassigned')
      ? [{ key: 'unassigned' as ListMode, label: `Unassigned ${unassignedCount}`, attention: unassignedCount > 0 && kind !== 'unassigned' }]
      : []),
    ...(total.notInterested > 0 || kind === 'not_interested'
      ? [{ key: 'not_interested' as ListMode, label: `Not interested ${total.notInterested}` }]
      : []),
    ...(total.referral > 0 || kind === 'referral'
      ? [{ key: 'referral' as ListMode, label: `Referral network ${total.referral}` }]
      : []),
    ...(tasksPane
      ? [{ key: 'tasks' as ListMode, label: taskBadge ? `Tasks ${taskBadge}` : 'Tasks', attention: taskBadge > 0 && kind !== 'tasks' }]
      : []),
    ...(jobsLens ? [{ key: 'jobs' as ListMode, label: jobCount != null ? `Jobs ${jobCount}` : 'Jobs'}] : []),
  ];
  const topLenses = lensList.slice(0, 3);
  const moreLenses = lensList.slice(3);
  const moreSelected = moreLenses.find((l) => l.key === kind) ?? null;

  const compactLenses = (
    <View style={styles.compactTop}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.flexOne}
        contentContainerStyle={styles.compactChips}
        keyboardShouldPersistTaps="handled">
        {topLenses.map((l) => (
          <LensChip key={l.key} label={l.label} selected={kind === l.key} onPress={() => onKind(l.key)} large />
        ))}
        {moreLenses.length ? (
          <LensChip
            label={moreSelected ? `${moreSelected.label.split(' ')[0]} ▾` : 'More ▾'}
            selected={moreSelected !== null}
            attention={moreLenses.some((l) => l.attention)}
            onPress={() => setMoreOpen(true)}
            large
          />
        ) : null}
      </ScrollView>
      <View style={styles.bellBox}>
        <AlertsBell color={colors.brassOnDark} size={22} />
      </View>
      <EditorSheet visible={moreOpen} title="Show" onClose={() => setMoreOpen(false)}>
        <View style={styles.moreList}>
          {lensList.map((l) => (
            <SheetRow
              key={l.key}
              label={l.label}
              selected={kind === l.key}
              dot={l.attention ? colors.amber : undefined}
              onPress={() => {
                setMoreOpen(false);
                onKind(l.key);
              }}
            />
          ))}
        </View>
      </EditorSheet>
    </View>
  );

  return (
    <View style={[styles.column, keyboardLift > 0 && { paddingBottom: keyboardLift }]}>
      {compact ? (
        compactLenses
      ) : (
        <View style={styles.headGround}>
          {searchRow}
          <View style={styles.filters}>
            {lensList.map((l) => (
              <LensChip key={l.key} label={l.label} selected={kind === l.key} attention={l.attention} onPress={() => onKind(l.key)} />
            ))}
          </View>
        </View>
      )}
      {kind !== 'tasks' && !replaceList && listHeader ? listHeader : null}
      {kind !== 'tasks' && replaceList ? (
        replaceList
      ) : kind === 'tasks' && tasksPane ? (
        tasksPane
      ) : (
        <FlatList
          ref={listRef}
          data={records}
          keyExtractor={(item) => item.key}
          onScrollToIndexFailed={() => {
            // Unmeasured rows: nothing to do, the selection already moved.
          }}
          renderItem={renderRow}
          style={styles.list}
          // Sales: room at the end so the bottom-right keypad button never covers the last row.
          contentContainerStyle={[styles.listContent, salesView && !compact && { paddingBottom: 80 }]}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={styles.empty}>
              {search ? 'Nobody matches that search.' : 'No records yet.'}
            </Text>
          }
        />
      )}
      {compact && notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {compact ? searchRow : null}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { flex: 1, backgroundColor: colors.canvas },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    margin: spacing.sm,
    marginBottom: spacing.xs,
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  // minWidth 0 lets the box shrink on a narrow screen, so the round buttons
  // (new, filter, import) always fit. Bigger touch targets (2026-10-09).
  searchInput: { flex: 1, minWidth: 0, color: colors.ink, fontSize: 16, fontWeight: '500', paddingVertical: 4 },
  filters: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingTop: spacing.xs,
    paddingBottom: spacing.sm + 2,
  },
  lens: {
    height: 30,
    paddingHorizontal: spacing.sm + 4,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.oliveLine,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lensOn: { backgroundColor: colors.sun, borderColor: colors.sun },
  lensAttention: { borderColor: colors.brassOnDark },
  lensText: { color: colors.textOnDark, fontSize: 13, fontWeight: '700' },
  lensTextAttention: { color: colors.brassOnDark },
  lensTextOn: { color: colors.textOnAction, fontWeight: '800' },
  headGround: { backgroundColor: crmBrand.ground, paddingTop: 2, borderBottomWidth: 3, borderBottomColor: colors.sun },
  lensLarge: { height: TOUCH },
  flexOne: { flex: 1 },
  compactTop: { backgroundColor: crmBrand.ground, borderBottomWidth: 3, borderBottomColor: colors.sun, flexDirection: 'row', alignItems: 'center', paddingTop: spacing.sm, paddingBottom: spacing.sm, gap: spacing.xs },
  compactChips: { gap: spacing.sm, paddingHorizontal: spacing.sm, alignItems: 'center' },
  bellBox: { minWidth: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center', marginRight: spacing.xs },
  moreList: { gap: 2 },
  searchRowCompact: { marginTop: spacing.xs, marginBottom: spacing.sm, paddingVertical: 4, paddingRight: spacing.xs },
  roundLarge: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  notice: {
    color: colors.ink,
    backgroundColor: colors.surfaceSunk,
    fontSize: 13,
    fontWeight: '700',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  swipeActions: { flexDirection: 'row', alignItems: 'stretch' },
  swipeAction: { width: 76, alignItems: 'center', justifyContent: 'center', gap: 3 },
  swipeCall: { backgroundColor: colors.sun },
  swipeTextBg: { backgroundColor: colors.oliveMid },
  swipeContacted: { backgroundColor: colors.olive },
  swipeText: { fontSize: 11, fontWeight: '800' },
  swipeTextDark: { color: colors.textInverse },
  swipeTextOnAction: { color: colors.textOnAction },
  newLead: { width: 36, height: 36, flexShrink: 0, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: crmBrand.bg },
  kbd: {
    color: colors.inkSoft,
    fontSize: 10,
    fontWeight: '800',
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  list: { flex: 1 },
  listContent: { paddingBottom: spacing.xl },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.sm,
    paddingRight: spacing.sm + 2,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  rowSelected: { backgroundColor: colors.card },
  rowOpaque: { backgroundColor: colors.canvas },
  accent: { width: 4, alignSelf: 'stretch', borderRadius: 2, backgroundColor: 'transparent', marginRight: -2 },
  accentSelected: { backgroundColor: colors.sun },
  rowPressed: { backgroundColor: crmBrand.bg },
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  name: { flex: 1, color: colors.ink, fontSize: 14, fontWeight: '600' },
  nameUnread: { fontWeight: '800' },
  rowMiddle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  owner: { flexShrink: 1, color: crmBrand.fg, fontSize: 12, fontWeight: '800' },
  ownerNobody: { color: colors.accentBrass, fontWeight: '700' },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  status: { flexShrink: 1, color: colors.inkSoft, fontSize: 12, fontWeight: '600' },
  time: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  stopPill: { backgroundColor: colors.dangerSoft, borderRadius: radii.pill, paddingHorizontal: 6, paddingVertical: 1 },
  stopPillText: { color: colors.danger, fontSize: 9, fontWeight: '800' },
  unreadPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: crmBrand.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadPillText: { color: colors.textInverse, fontSize: 10, fontWeight: '800' },
  empty: { color: colors.inkSoft, fontSize: 13, fontWeight: '600', textAlign: 'center', padding: spacing.lg },
  pressed: { opacity: 0.6 },
  // Filter button lit up while filters are on, with their count (2026-10-07).
  filterOn: { backgroundColor: colors.sun, flexDirection: 'row', gap: 3, width: undefined, paddingHorizontal: 10 },
  filterBadge: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
});
