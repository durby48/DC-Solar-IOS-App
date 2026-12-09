import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

import { DetailPanel } from '@/components/crm/workspace/DetailPanel';
import { CrmRail, CrmSectionPane, useCrmRail, WORKSPACE_SECTION } from '@/components/crm/workspace/CrmRail';
import { ActiveFilters, FilterPanel } from '@/components/crm/workspace/FilterPanel';
import { ProspectForm } from '@/components/crm/workspace/ProspectForm';
import { RecordList, type ListMode } from '@/components/crm/workspace/RecordList';
import { placeRecordCall } from '@/components/crm/workspace/RecordActions';
import { TasksPane } from '@/components/crm/workspace/TasksPane';
import { WorkspaceCenter } from '@/components/crm/workspace/WorkspaceCenter';
import { PipelineBoard } from '@/components/PipelineBoard';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { fetchAssignmentsByJob, type Assignment } from '@/lib/assignments';
import {
  fetchCommsSettings,
  fetchTemplates,
  fetchThread,
  useCommsRealtime,
  type CommsMessage,
  type CommsSettings,
  type MessageTemplate,
} from '@/lib/comms';
import {
  fetchCustomerFinance,
  fetchCustomerJobs,
  fetchCustomerNotes,
  fetchRecordNotes,
  type CustomerFinanceRow,
  type CustomerJob,
  type CustomerNote,
} from '@/lib/crm';
import {
  composeActivity,
  fetchJobStageHistory,
  fetchLeadStatusHistory,
  fetchWorkspaceRecords,
  filterRecords,
  isProspect,
  isUnassigned,
  type ActivityEvent,
  type StageChange,
  type WorkspaceRecord,
} from '@/lib/crmWorkspace';
import { fetchRecordEmailThreads, type RecordEmailResult } from '@/lib/crmEmail';
import { fetchCustomerDocuments, type CustomerDocument } from '@/lib/customers';
import { fetchLeadAppointments, type LeadAppointment } from '@/lib/leadAppointments';
import { fetchEmployeeOptions } from '@/lib/myhours';
import { activeCount, applyFilters, filterOptions, loadFilters, saveFilters, type CrmFilters } from '@/lib/crmFilters';
import { assignLeads } from '@/lib/leadImport';
import { fetchJobsBoardData, type JobsBoardData } from '@/lib/pipeline';
import { fetchSalesTeam, setLeadStatus } from '@/lib/sales';
import { useRole } from '@/lib/role';
import { isCompanyJob, stageOrDefault } from '@/lib/stages';
import { countDueNow, fetchTasks, type Task } from '@/lib/tasks';
import { type Job } from '@/lib/types';
import { firstName, loadStaffNames } from '@/lib/staffNames';

/**
 * The CRM workspace: list · conversation/activity · details, on one screen.
 *
 * THIS COMPONENT OWNS SELECTION AND FETCHING; the three columns are dumb.
 * The list is one composed read (`fetchWorkspaceRecords`); selecting a
 * record loads its thread, notes, jobs, money rows and documents once and
 * hands them down. The timeline is derived from those same loads
 * (`composeActivity`) — no extra round trips, no activity table.
 *
 * THREE LAYOUTS FROM ONE STATE, chosen by width, so nothing about the data
 * flow cares whether it is on a 27" monitor or a phone:
 *   ≥ 1100  list | center | detail
 *   ≥ 760   list | center, detail slides in over the center on demand
 *   < 760   list, then the record full-width with a back button
 *
 * Web-first (2026-09-07): reachable from the CRM tab, which the tab bar only
 * shows on web. The route still renders on a phone (a deep link, a future
 * native tab) and just gets the narrow layout.
 *
 * JOBS LENS (2026-09-12). A fifth chip on the list swaps the centre and
 * detail columns for the Pipeline's stage-column board (`PipelineBoard`,
 * the same component the Pipeline tab renders at desk width), fed by
 * `fetchJobsBoardData` — loaded the first time the lens is opened, refetched
 * after a card moves column. Clicking a card, or the customer line on it,
 * selects that customer in the list and returns to the record lens, so the
 * board is a way INTO a record, not a second Pipeline. The lens is remembered
 * with the selection. The Pipeline tab stays the crew's field view.
 *
 * SALES (2026-10-05). A `sales` login gets this workspace too — it is their
 * whole app. RLS already narrows every read to their own prospects, leads and
 * customers (2026-10-05_sales_role.sql); here the lenses become Prospects /
 * Leads / Customers / Tasks, "add" opens `ProspectForm` in place of the
 * centre column, and the Jobs lens and email are not loaded.
 *
 * DEEP LINKS (2026-10-06, Sales Home). `/workspace?open=lead:<id>` selects a
 * record, `?lens=prospect|working|customer|tasks` picks a list lens, and
 * `?new=prospect` opens the prospect form — how the Sales Home's cards land
 * in the right place. Each is applied once, then cleared from the URL so a
 * later visit to the tab starts where the rep left it.
 */

const WIDE = 1100;
// Rep colours are TEXT on the cream row (owner pill), so every one is a 4.5:1+ jewel tone.
const OWNER_COLORS = [colors.ocean, colors.amber, colors.violet, colors.teal, colors.coral, colors.lime, colors.rose];
const LENSES: ListMode[] = ['all', 'customer', 'lead', 'prospect', 'working', 'unassigned', 'not_interested', 'referral', 'tasks', 'jobs'];
const MEDIUM = 760;

/**
 * Where you were (Phase 8): the last selected record and lens survive a
 * reload, a tab change and coming back tomorrow. Web reads localStorage
 * synchronously; the iPhone app (2026-12-07) keeps the same JSON in
 * AsyncStorage and restores it once the async read lands. Read once when the
 * list first loads; a record that no longer exists is simply ignored.
 */
const REMEMBER_KEY = 'dcsolar.crm.workspace';
type Remembered = { selectedKey: string | null; kind: ListMode };
const NOTHING: Remembered = { selectedKey: null, kind: 'all' };
function parseRemembered(raw: string | null): Remembered {
  if (!raw) return NOTHING;
  try {
    const parsed = JSON.parse(raw) as { selectedKey?: unknown; kind?: unknown };
    const kind = parsed.kind;
    return {
      selectedKey: typeof parsed.selectedKey === 'string' ? parsed.selectedKey : null,
      kind:
        kind === 'customer' || kind === 'lead' || kind === 'prospect' || kind === 'working' || kind === 'unassigned' || kind === 'referral' || kind === 'tasks' || kind === 'jobs'
          ? kind
          : 'all',
    };
  } catch {
    return NOTHING;
  }
}
/** Web: synchronous. Native: always NOTHING here — see `rememberedAsync`. */
function remembered(): Remembered {
  try {
    if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return NOTHING;
    return parseRemembered(localStorage.getItem(REMEMBER_KEY));
  } catch {
    return NOTHING;
  }
}
async function rememberedAsync(): Promise<Remembered> {
  if (Platform.OS === 'web') return remembered();
  try {
    return parseRemembered(await AsyncStorage.getItem(REMEMBER_KEY));
  } catch {
    return NOTHING;
  }
}
function remember(state: Remembered): void {
  try {
    if (Platform.OS !== 'web') {
      void AsyncStorage.setItem(REMEMBER_KEY, JSON.stringify(state)).catch(() => undefined);
      return;
    }
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(REMEMBER_KEY, JSON.stringify(state));
  } catch {
    // Private mode, quota, blocked storage: forgetting is fine.
  }
}

/**
 * Lighter reloads (2026-12-07). The last list read, kept for the life of the
 * JS session, so a remount (role flip, coming back to the tab) shows rows at
 * once instead of a spinner; and a focus within FOCUS_FRESH_MS of the last
 * read skips the refetch. Realtime, saves and pull-to-retry still call
 * `loadList` directly and always fetch. Written only from `loadList`, read
 * only in state initialisers / the focus check — never aliased and cleared
 * (the React Compiler pitfall in HANDOFF, 2026-11-08).
 */
const FOCUS_FRESH_MS = 30_000;
let listCache: { records: WorkspaceRecord[]; hasMoney: boolean; at: number; sales: boolean } | null = null;

/**
 * Narrow layout: a left-edge swipe (native) runs `onBack`, like a stack
 * screen's back gesture. Only starts within 24 pt of the left edge, so list
 * rows' own swipes and horizontal scrollers are untouched.
 */
function EdgeSwipeBack({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .hitSlop({ left: 0, width: 24 })
        .activeOffsetX(16)
        .failOffsetY([-20, 20])
        .onEnd((e) => {
          if (e.translationX > 70 || e.velocityX > 600) onBack();
        }),
    [onBack],
  );
  if (Platform.OS === 'web') return <>{children}</>;
  return (
    <GestureDetector gesture={gesture}>
      <View style={styles.single} collapsable={false}>
        {children}
      </View>
    </GestureDetector>
  );
}

/** The narrow layout's back control: a real ≥ 44 pt header row. */
function BackHeader({ label = 'All records', title, onPress }: { label?: string; title?: string; onPress: () => void }) {
  return (
    <View style={styles.backBar}>
      <Pressable
        onPress={onPress}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`Back to ${label.toLowerCase()}`}
        style={({ pressed }) => [styles.back, pressed && styles.pressed]}>
        <Ionicons name="chevron-back" size={22} color={hubColors.crm.fg} />
        <Text style={styles.backText}>{label}</Text>
      </Pressable>
      {title ? (
        <Text style={styles.backTitle} numberOfLines={1}>
          {title}
        </Text>
      ) : null}
    </View>
  );
}

export function CrmWorkspace() {
  const role = useRole();
  const isSales = role?.isSales === true;
  // Admins and sales managers run assignment (2026-10-07).
  const isManager = role?.isSalesManager === true;
  const canManage = role?.isAdmin === true || isManager;
  const router = useRouter();
  const { width } = useWindowDimensions();
  const layout: 'wide' | 'medium' | 'narrow' = width >= WIDE ? 'wide' : width >= MEDIUM ? 'medium' : 'narrow';
  // The CRM rail (2026-10-12): admins, where the columns fit.
  const rail = useCrmRail();
  const showRail = role?.isAdmin === true && layout !== 'narrow';
  const inSection = showRail && rail.section !== WORKSPACE_SECTION;

  const [records, setRecords] = useState<WorkspaceRecord[]>(() => listCache?.records ?? []);
  const [hasMoney, setHasMoney] = useState(() => listCache?.hasMoney ?? false);
  const [listStatus, setListStatus] = useState<'loading' | 'ok' | 'unavailable'>(() => (listCache ? 'ok' : 'loading'));
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<ListMode>(() => remembered().kind);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const restored = useRef(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [addingProspect, setAddingProspect] = useState(false);

  const [settings, setSettings] = useState<CommsSettings | null>(null);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [reps, setReps] = useState<{ email: string; name: string }[]>([]);
  const [assignments, setAssignments] = useState<Map<string, Assignment[]>>(new Map());
  const [documents, setDocuments] = useState<Map<string, CustomerDocument[]>>(new Map());
  // Every task the caller may read (RLS: all for admins). The record's own
  // tasks are a filter over this, so a tick anywhere refreshes one read.
  const [tasks, setTasks] = useState<Task[]>([]);
  // The Jobs lens's board data. Null until the lens is first opened.
  const [board, setBoard] = useState<JobsBoardData | null>(null);
  const [boardLoading, setBoardLoading] = useState(false);

  // Per-selection loads.
  const [messages, setMessages] = useState<CommsMessage[]>([]);
  const [notes, setNotes] = useState<CustomerNote[]>([]);
  const [notesAvailable, setNotesAvailable] = useState(true);
  const [jobs, setJobs] = useState<CustomerJob[]>([]);
  const [finance, setFinance] = useState<CustomerFinanceRow[]>([]);
  const [history, setHistory] = useState<StageChange[]>([]);
  const [appointments, setAppointments] = useState<LeadAppointment[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  // Email is read live from Gmail (a couple of seconds), so it loads beside
  // the record's other data rather than holding it up. null = loading.
  const [email, setEmail] = useState<RecordEmailResult | null>(null);
  const emailFor = useRef<string | null>(null);
  const detailFor = useRef<string | null>(null);

  const loadTasks = useCallback(async () => {
    const result = await fetchTasks({ all: true });
    setTasks(result.status === 'ok' ? result.tasks : []);
  }, []);

  const loadList = useCallback(async () => {
    const [result, s, t, r, a, d] = await Promise.all([
      fetchWorkspaceRecords(),
      fetchCommsSettings(),
      fetchTemplates(),
      // The sales app reads names from sales_team() (employees is admin-read).
      role?.isSales ? fetchSalesTeam() : fetchEmployeeOptions(),
      fetchAssignmentsByJob(),
      fetchCustomerDocuments(),
      loadTasks(),
      loadStaffNames(),
    ]);
    setRecords(result.records);
    setHasMoney(result.hasMoney);
    setListStatus(result.status === 'ok' ? 'ok' : 'unavailable');
    listCache =
      result.status === 'ok'
        ? { records: result.records, hasMoney: result.hasMoney, at: Date.now(), sales: role?.isSales === true }
        : null;
    setSettings(s);
    setTemplates(t);
    setReps(r);
    setAssignments(a ?? new Map());
    setDocuments(d ?? new Map());
  }, [loadTasks, role?.isSales]);

  const loadBoard = useCallback(async () => {
    setBoardLoading(true);
    const data = await fetchJobsBoardData({ admin: role?.isAdmin === true });
    setBoard(data);
    setBoardLoading(false);
  }, [role?.isAdmin]);

  // The list's lookups (settings, templates, reps, tasks…) ride along with
  // the rows, so a remount that kept cached rows still needs them once.
  const lookupsLoaded = useRef(false);
  useFocusEffect(
    useCallback(() => {
      // Fresh enough (< 30 s, same role shape): keep what is on screen.
      // Realtime keeps it current meanwhile.
      const fresh =
        listCache !== null &&
        lookupsLoaded.current &&
        listCache.sales === (role?.isSales === true) &&
        Date.now() - listCache.at < FOCUS_FRESH_MS;
      if (!fresh) {
        lookupsLoaded.current = true;
        void loadList();
      }
      // A stage edit made elsewhere (job editor, Pipeline tab) should be on
      // the board when the tab regains focus — but only if it is showing.
      if (kind === 'jobs' && !fresh) void loadBoard();
    }, [loadList, loadBoard, kind, role?.isSales]),
  );

  // A lens a sales rep does not have (remembered from an admin session on the
  // same browser) falls back to All.
  useEffect(() => {
    if (isSales && (kind === 'jobs' || kind === 'lead' || (kind === 'unassigned' && !isManager))) setKind('all');
  }, [isSales, isManager, kind]);

  // First open of the Jobs lens (including a remembered one).
  useEffect(() => {
    if (kind === 'jobs' && board === null && !boardLoading) void loadBoard();
  }, [kind, board, boardLoading, loadBoard]);

  const selected = useMemo(() => records.find((r) => r.key === selectedKey) ?? null, [records, selectedKey]);

  /** A board card (or its customer line) → that customer, in the record lens. */
  const selectCustomerFromBoard = useCallback(
    (customerId: string) => {
      const key = `customer:${customerId}`;
      setKind('all');
      setDetailOpen(false);
      if (records.some((r) => r.key === key)) {
        setSelectedKey(key);
      } else {
        // Archived, or created since the list loaded: the record screen still has it.
        router.push({ pathname: '/crm/[id]', params: { id: customerId } });
      }
    },
    [records, router],
  );
  const openJobFromBoard = useCallback(
    (job: Job) => {
      if (job.customer_id) selectCustomerFromBoard(job.customer_id);
      else router.push({ pathname: '/job/[id]', params: { id: job.id } });
    },
    [router, selectCustomerFromBoard],
  );

  // The remembered state: synchronous on the web, an async read on the phone.
  const [memory, setMemory] = useState<Remembered | null>(() => (Platform.OS === 'web' ? remembered() : null));
  // A deep link that already chose a lens / record wins over the memory.
  const linkApplied = useRef(false);
  useEffect(() => {
    if (memory) return;
    let cancelled = false;
    void rememberedAsync().then((m) => {
      if (cancelled) return;
      if (!linkApplied.current && m.kind !== 'all') setKind(m.kind);
      setMemory(m);
    });
    return () => {
      cancelled = true;
    };
  }, [memory]);

  // Restore the last record once the list is in; remember every change after.
  useEffect(() => {
    if (restored.current || records.length === 0 || !memory) return;
    restored.current = true;
    const last = memory.selectedKey;
    if (last && !selectedKey && !linkApplied.current && records.some((r) => r.key === last)) setSelectedKey(last);
  }, [records, selectedKey, memory]);
  useEffect(() => {
    if (restored.current) remember({ selectedKey, kind });
  }, [selectedKey, kind]);

  // Deep links from the Sales Home. Declared after the restore above so a
  // link wins over the remembered record when both land on the first load.
  // `channel` (2026-11-08, notification taps): open the record on its texts
  // or its email. Nothing happens until the role is known — on a cold start
  // `role` is null for the first renders, and acting then dropped
  // `new=prospect` for reps (it looked like "not sales").
  const params = useLocalSearchParams<{ open?: string; lens?: string; new?: string; channel?: string }>();
  const [focus, setFocus] = useState<{ channel: 'sms' | 'email'; nonce: number } | null>(null);
  useEffect(() => {
    if (!params.open && !params.lens && !params.new) return;
    if (!role) return; // wait for the role
    if (params.open && records.length === 0) return; // wait for the list
    linkApplied.current = true;
    if (params.new === 'prospect' && isSales) {
      setAddingProspect(true);
      setSelectedKey(null);
    } else if (params.open) {
      setKind('all');
      setSelectedKey(params.open);
      setDetailOpen(false);
      setAddingProspect(false);
      if (params.channel === 'sms' || params.channel === 'email') {
        setFocus({ channel: params.channel, nonce: Date.now() });
      }
    } else if (params.lens && LENSES.includes(params.lens as ListMode)) {
      setKind(params.lens as ListMode);
      setSelectedKey(null);
      setAddingProspect(false);
    }
    router.setParams({ open: undefined, lens: undefined, new: undefined, channel: undefined });
  }, [params.open, params.lens, params.new, params.channel, records.length, role, isSales, router]);

  const loadedKey = useRef<string | null>(null);
  const loadSelected = useCallback(async (record: WorkspaceRecord) => {
    // Same guard as loadEmail: clicking A then B quickly must not land A's
    // messages, notes and money under B when A's slower fetch resolves last.
    detailFor.current = record.key;
    // The spinner only for a DIFFERENT record (2026-11-08). A refresh of the
    // open one (realtime, a note saved, a text marked read) updates in place:
    // swapping the pane for a spinner unmounted the composer and threw away
    // whatever was being typed a second after every message event.
    const quiet = loadedKey.current === record.key;
    if (!quiet) setDetailLoading(true);
    if (record.kind === 'customer') {
      const [thread, noteResult, jobRows] = await Promise.all([
        fetchThread(record.id),
        fetchCustomerNotes(record.id),
        fetchCustomerJobs(record.id),
      ]);
      const jobIds = jobRows.map((j) => j.id);
      const [financeResult, stageHistory] = await Promise.all([
        fetchCustomerFinance(record.id, jobIds),
        fetchJobStageHistory(jobIds),
      ]);
      if (detailFor.current !== record.key) return;
      setMessages(thread);
      setNotes(noteResult.status === 'ok' ? noteResult.notes : []);
      setNotesAvailable(noteResult.status === 'ok');
      setJobs(jobRows);
      setFinance(financeResult.status === 'ok' ? financeResult.entries : []);
      setHistory(stageHistory);
      setAppointments([]);
    } else {
      const [thread, statusHistory, appts, noteResult] = await Promise.all([
        fetchThread(record.id, { byLead: true }),
        fetchLeadStatusHistory(record.id),
        fetchLeadAppointments(record.id),
        fetchRecordNotes({ leadId: record.id }),
      ]);
      if (detailFor.current !== record.key) return;
      setMessages(thread);
      setNotes(noteResult.status === 'ok' ? noteResult.notes : []);
      setNotesAvailable(noteResult.status === 'ok');
      setJobs([]);
      setFinance([]);
      setHistory(statusHistory);
      setAppointments(appts.status === 'ok' ? appts.appointments : []);
    }
    loadedKey.current = record.key;
    setDetailLoading(false);
  }, []);

  const loadEmail = useCallback(async (record: WorkspaceRecord) => {
    emailFor.current = record.key;
    setEmail(null);
    const result = await fetchRecordEmailThreads(record.email);
    // The user may have clicked on; a slow Gmail answer must not land on the wrong record.
    if (emailFor.current === record.key) setEmail(result);
  }, []);

  // Not for sales: the CRM's Gmail view is the company mailbox, theirs is not
  // connected, and the email pane is hidden from them.
  useEffect(() => {
    if (selected && !isSales) void loadEmail(selected);
  }, [selected?.key, loadEmail, isSales]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadAppointments = useCallback(async (record: WorkspaceRecord) => {
    if (record.kind !== 'lead') return;
    const appts = await fetchLeadAppointments(record.id);
    setAppointments(appts.status === 'ok' ? appts.appointments : []);
  }, []);

  useEffect(() => {
    if (selected) void loadSelected(selected);
  }, [selected?.key, loadSelected]); // eslint-disable-line react-hooks/exhaustive-deps

  // A reply, a delivery receipt, a call ending: refresh the list ordering
  // and the open record's timeline. The focus refetch stays the source of
  // truth. COALESCED: the subscription fires on every `messages` row change
  // company-wide, and one outbound text produces queued → sent → delivered
  // in a few seconds — each of which used to reload the whole workspace
  // (about fifteen queries). One trailing reload per burst instead.
  const realtimeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (realtimeTimer.current) clearTimeout(realtimeTimer.current);
  }, []);
  useCommsRealtime(
    useCallback(() => {
      if (realtimeTimer.current) clearTimeout(realtimeTimer.current);
      realtimeTimer.current = setTimeout(() => {
        realtimeTimer.current = null;
        void loadList();
        if (selected) void loadSelected(selected);
      }, 1500);
    }, [loadList, loadSelected, selected]),
  );

  const refreshAll = useCallback(async () => {
    await loadList();
    if (selected) await loadSelected(selected);
  }, [loadList, loadSelected, selected]);

  const recordTasks = useMemo(
    () =>
      selected
        ? tasks.filter((t) => (selected.kind === 'customer' ? t.customer_id === selected.id : t.lead_id === selected.id))
        : [],
    [selected, tasks],
  );

  const events: ActivityEvent[] = useMemo(
    () =>
      selected
        ? composeActivity({
            messages,
            notes,
            jobs,
            finance,
            lead: selected.lead,
            history,
            tasks: recordTasks,
            appointments,
            emails: email?.status === 'ok' ? { mailbox: email.mailbox, threads: email.threads } : undefined,
          })
        : [],
    [selected, messages, notes, jobs, finance, history, recordTasks, appointments, email],
  );

  // One person, one row (2026-10-05). A booked lead also has a customer
  // record behind it (book_service_visit makes one). Until the visit is paid
  // the rep keeps working the LEAD and never sees that customer; admins see
  // the CUSTOMER (tagged Not paid) and not the lead.
  const roleRecords = useMemo(
    () =>
      records.filter((r) =>
        isSales
          ? !(r.kind === 'customer' && r.serviceStatus === 'unpaid')
          : !(r.kind === 'lead' && (r.lead?.status === 'scheduled' || r.lead?.status === 'visit_done')),
      ),
    [records, isSales],
  );

  // Filter & sort (2026-10-07): applied after the lens and the search box.
  const [filters, setFiltersState] = useState<CrmFilters>(() => loadFilters());
  const [filterOpen, setFilterOpen] = useState(false);
  const setFilters = useCallback((next: CrmFilters) => {
    setFiltersState(next);
    saveFilters(next);
  }, []);
  const options = useMemo(() => filterOptions(roleRecords), [roleRecords]);

  const visible = useMemo(
    () =>
      applyFilters(
        filterRecords(
          roleRecords,
          kind === 'tasks' || kind === 'jobs' ? '' : search,
          kind === 'tasks' || kind === 'jobs' ? 'all' : kind,
        ),
        filters,
        tasks,
      ),
    [roleRecords, search, kind, filters, tasks],
  );
  // On the Jobs lens the search box filters the board, not the list.
  const boardJobs = useMemo(() => {
    if (!board) return [];
    const q = search.trim().toLowerCase();
    if (!q) return board.jobs;
    return board.jobs.filter(
      (j) =>
        j.name.toLowerCase().includes(q) ||
        j.job_number?.toLowerCase().includes(q) ||
        j.customer?.name.toLowerCase().includes(q) ||
        j.address?.toLowerCase().includes(q),
    );
  }, [board, search]);
  const openJobCount = useMemo(
    () =>
      board
        ? board.jobs.filter((j) => !isCompanyJob(j) && stageOrDefault(j.stage, j.status) !== 'Complete').length
        : undefined,
    [board],
  );
  const taskBadge = useMemo(() => countDueNow(tasks), [tasks]);
  const totals = useMemo(
    () => ({
      customers: roleRecords.filter((r) => r.kind === 'customer' && !r.referral).length,
      referral: roleRecords.filter((r) => r.referral).length,
      leads: roleRecords.filter((r) => r.kind === 'lead').length,
      prospects: roleRecords.filter(isProspect).length,
      working: roleRecords.filter((r) => r.kind === 'lead' && !isProspect(r) && r.lead?.status !== 'lost').length,
      notInterested: roleRecords.filter((r) => r.kind === 'lead' && r.lead?.status === 'lost').length,
    }),
    [roleRecords],
  );
  const unassignedCount = useMemo(() => roleRecords.filter(isUnassigned).length, [roleRecords]);

  // Owner chip per lead row, coloured per person so a glance tells them apart.
  const ownerOf = useCallback(
    (r: WorkspaceRecord) => {
      if (r.kind !== 'lead') return null;
      const owner = r.lead?.assigned_to?.toLowerCase() ?? null;
      if (!owner) return { label: 'Unassigned', color: colors.inkSoft };
      const i = Math.max(0, reps.findIndex((p) => p.email.toLowerCase() === owner));
      const name = reps.find((p) => p.email.toLowerCase() === owner)?.name ?? owner.split('@')[0];
      return { label: owner === role?.email?.toLowerCase() ? 'You' : name.split(' ')[0], color: OWNER_COLORS[i % OWNER_COLORS.length] };
    },
    [reps, role?.email],
  );

  // Bulk assign (2026-10-07): the first N of the Unassigned list, as shown
  // (search applies), to one person — one push for the batch.
  const [assignCount, setAssignCount] = useState<number | 'all'>(25);
  const [assignTo, setAssignTo] = useState<string | null>(null);
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignNote, setAssignNote] = useState<{ ok: boolean; text: string } | null>(null);
  const runAssign = useCallback(async () => {
    if (!assignTo) {
      setAssignNote({ ok: false, text: 'Pick who gets them.' });
      return;
    }
    const pool = visible.filter(isUnassigned);
    const ids = (assignCount === 'all' ? pool : pool.slice(0, assignCount)).map((r) => r.id);
    if (ids.length === 0) return;
    setAssignBusy(true);
    setAssignNote(null);
    const result = await assignLeads(ids, assignTo);
    setAssignBusy(false);
    const who = reps.find((r) => r.email === assignTo)?.name ?? assignTo;
    setAssignNote(result.ok ? { ok: true, text: `Gave ${result.count} to ${who}.` } : { ok: false, text: result.message });
    if (result.ok) void loadList();
  }, [assignTo, assignCount, visible, reps, loadList]);

  // List row swipe actions (phone, 2026-12-07).
  const [listNotice, setListNotice] = useState<string | null>(null);
  const callFromList = useCallback(
    (r: WorkspaceRecord) => {
      const notice = placeRecordCall(r, { isSales, router });
      setListNotice(notice);
    },
    [isSales, router],
  );
  const textFromList = useCallback((r: WorkspaceRecord) => {
    setKind((k) => (k === 'tasks' || k === 'jobs' ? 'all' : k));
    setSelectedKey(r.key);
    setDetailOpen(false);
    setAddingProspect(false);
    setFocus({ channel: 'sms', nonce: Date.now() });
  }, []);
  const markContacted = useCallback(
    async (r: WorkspaceRecord) => {
      if (r.kind !== 'lead') return;
      const result = await setLeadStatus(r.id, 'contacted');
      setListNotice(result.ok ? `${r.name} marked contacted.` : result.message);
      if (result.ok) void loadList();
    },
    [loadList],
  );
  useEffect(() => {
    if (!listNotice) return;
    const t = setTimeout(() => setListNotice(null), 4000);
    return () => clearTimeout(t);
  }, [listNotice]);

  // "Estimate" converted a lead: land on the new customer when coming back.
  const onEstimateReady = useCallback(
    (customerId: string | null) => {
      void loadList().then(() => {
        if (customerId) {
          setKind('all');
          setSelectedKey(`customer:${customerId}`);
        }
      });
    },
    [loadList],
  );

  const backToList = useCallback(() => {
    setSelectedKey(null);
    setDetailOpen(false);
  }, []);

  if (role && !role.isAdmin && !role.isSales) {
    return (
      <View style={styles.center}>
        <Ionicons name="lock-closed" size={26} color={hubColors.crm.fg} />
        <Text style={styles.centerTitle}>Admins only</Text>
        <Text style={styles.centerBody}>
          The CRM workspace carries customer conversations, which hold prices and addresses, so it is
          limited to owners and operators.
        </Text>
      </View>
    );
  }

  if (listStatus === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={hubColors.crm.fg} />
      </View>
    );
  }

  if (listStatus === 'unavailable') {
    return (
      <View style={styles.center}>
        <Ionicons name="cloud-offline-outline" size={26} color={colors.inkSoft} />
        <Text style={styles.centerTitle}>Could not load customers</Text>
        <Text style={styles.centerBody}>Check the connection and try again.</Text>
        <Pressable onPress={() => void loadList()} style={({ pressed }) => [styles.retry, pressed && styles.pressed]}>
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  const list = (
    <RecordList
      records={visible}
      total={totals}
      selectedKey={selectedKey}
      onSelect={(r) => {
        setSelectedKey(r.key);
        setDetailOpen(false);
        setAddingProspect(false);
      }}
      search={search}
      onSearch={setSearch}
      kind={kind}
      onKind={setKind}
      onNewLead={
        isSales
          ? () => {
              setAddingProspect(true);
              setSelectedKey(null);
            }
          : () => router.push('/leads' as never)
      }
      taskBadge={taskBadge}
      jobsLens={!isSales}
      jobCount={openJobCount}
      salesView={isSales}
      onImport={role?.isAdmin ? () => router.push('/crm/import' as never) : undefined}
      onFilter={() => setFilterOpen((v) => !v)}
      compact={layout === 'narrow'}
      onCallRecord={layout === 'narrow' ? callFromList : undefined}
      onTextRecord={layout === 'narrow' ? textFromList : undefined}
      onMarkContacted={layout === 'narrow' ? (r) => void markContacted(r) : undefined}
      notice={layout === 'narrow' ? listNotice : null}
      filterCount={activeCount(filters) + (filters.sort !== 'activity' ? 1 : 0)}
      replaceList={
        filterOpen ? (
          <FilterPanel
            filters={filters}
            onChange={setFilters}
            options={options}
            reps={canManage ? reps : undefined}
            shown={visible.length}
            onDone={() => setFilterOpen(false)}
          />
        ) : undefined
      }
      unassignedCount={canManage ? unassignedCount : undefined}
      ownerOf={canManage ? ownerOf : undefined}
      listHeader={
        <>
          <ActiveFilters
            filters={filters}
            onChange={setFilters}
            repName={(email) => reps.find((r) => r.email.toLowerCase() === email)?.name ?? email}
            onOpen={() => setFilterOpen(true)}
          />
          {kind === 'unassigned' && canManage && unassignedCount > 0 ? (
          <View style={styles.assignBar}>
            <Text style={styles.assignLabel}>Give the first</Text>
            <View style={styles.assignChips}>
              {([10, 25, 50, 'all'] as const).map((n) => (
                <Pressable
                  key={String(n)}
                  onPress={() => setAssignCount(n)}
                  style={[styles.assignChip, layout === 'narrow' && styles.assignChipLarge, assignCount === n && styles.assignChipOn]}>
                  <Text style={[styles.assignChipText, assignCount === n && styles.assignChipTextOn]}>
                    {n === 'all' ? 'All' : n}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.assignLabel}>to</Text>
            <View style={styles.assignChips}>
              {reps.map((r) => (
                <Pressable
                  key={r.email}
                  onPress={() => setAssignTo(r.email)}
                  style={[styles.assignChip, layout === 'narrow' && styles.assignChipLarge, assignTo === r.email && styles.assignChipOn]}>
                  <Text style={[styles.assignChipText, assignTo === r.email && styles.assignChipTextOn]}>{firstName(r.name)}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable
              onPress={() => void runAssign()}
              disabled={assignBusy}
              style={({ pressed }) => [styles.assignGo, layout === 'narrow' && styles.assignChipLarge, (pressed || assignBusy) && styles.pressed]}>
              {assignBusy ? (
                <ActivityIndicator size="small" color={colors.textOnAction} />
              ) : (
                <Text style={styles.assignGoText}>Assign</Text>
              )}
            </Pressable>
            {assignNote ? (
              <Text style={[styles.assignNote, !assignNote.ok && styles.assignNoteBad]}>{assignNote.text}</Text>
            ) : null}
          </View>
          ) : null}
        </>
      }
      tasksPane={
        <TasksPane
          tasks={tasks}
          records={records}
          reps={reps}
          myEmail={role?.email ?? null}
          query={search}
          onChanged={() => void loadTasks()}
          onSelectRecord={(r) => {
            setSelectedKey(r.key);
            setDetailOpen(false);
          }}
        />
      }
    />
  );

  const placeholder = (
    <View style={styles.center}>
      <Ionicons name="people-outline" size={26} color={colors.inkSoft} />
      <Text style={styles.centerTitle}>Pick a customer or lead</Text>
      <Text style={styles.centerBody}>
        Their texts, calls, notes, jobs and paperwork show up here, in one place.
      </Text>
    </View>
  );

  const prospectForm =
    addingProspect && role?.email ? (
      <ProspectForm
        myEmail={role.email}
        onCancel={() => setAddingProspect(false)}
        onCreated={(leadId) => {
          setAddingProspect(false);
          void loadList().then(() => {
            setKind('all');
            setSelectedKey(`lead:${leadId}`);
          });
        }}
      />
    ) : null;

  const center = prospectForm ?? (selected ? (
    <WorkspaceCenter
      record={selected}
      settings={settings}
      templates={templates}
      tech={role?.displayName ?? null}
      notes={notes}
      notesAvailable={notesAvailable}
      events={events}
      loading={detailLoading}
      focus={focus}
      email={email}
      onNotesChanged={() => void loadSelected(selected)}
      onEmailChanged={() => void loadEmail(selected)}
      onRecordChanged={() => void refreshAll()}
      onOpenDetail={layout === 'wide' ? undefined : () => setDetailOpen(true)}
      compact={layout === 'narrow'}
      job={selected.currentJob ? (jobs.find((j) => j.id === selected.currentJob?.id) ?? null) : null}
      reps={reps}
      canEditStage={role?.isAdmin === true}
      onAppointmentsChanged={() => void loadAppointments(selected)}
      onEstimateReady={onEstimateReady}
      ownerNote={(() => {
        // Working someone else's lead: say whose it is, and whose number it texts from.
        const owner = selected.kind === 'lead' ? selected.lead?.assigned_to?.toLowerCase() : null;
        if (!canManage || !owner || owner === role?.email?.toLowerCase()) return null;
        const name = reps.find((p) => p.email.toLowerCase() === owner)?.name ?? owner;
        return `${name.split(' ')[0]}'s lead · you're texting and calling from your own number`;
      })()}
    />
  ) : (
    placeholder
  ));

  const detail = selected ? (
    <DetailPanel
      record={selected}
      jobs={jobs}
      finance={finance}
      documents={documents.get(selected.id) ?? []}
      assignments={assignments.get(selected.currentJob?.id ?? '') ?? []}
      reps={reps}
      hasMoney={hasMoney}
      tasks={recordTasks}
      appointments={appointments}
      myEmail={role?.email ?? null}
      canEditStage={role?.isAdmin === true}
      canAssign={canManage}
      onChanged={() => void refreshAll()}
      onTasksChanged={() => void loadTasks()}
      onAppointmentsChanged={() => void loadAppointments(selected)}
      onClose={layout === 'wide' ? undefined : () => setDetailOpen(false)}
    />
  ) : null;

  // The Jobs lens: the Pipeline's board where the centre and detail columns
  // were. Same props as the Pipeline tab hands it, plus the two callbacks
  // that turn a click into a selection here instead of a navigation.
  const boardPane = (
    <View style={styles.boardPane}>
      <View style={styles.boardHead}>
        <View style={styles.boardTitleRow}>
          <View style={styles.boardDot} />
          <Text style={styles.boardTitle}>Jobs board</Text>
          {board ? (
            <Text style={styles.boardMeta}>
              {openJobCount ?? 0} open · click a card to open its customer
            </Text>
          ) : null}
        </View>
        <View style={styles.boardActions}>
          <Pressable
            onPress={() => void loadBoard()}
            disabled={boardLoading}
            hitSlop={6}
            accessibilityLabel="Refresh the board"
            style={({ pressed }) => [styles.boardAction, pressed && styles.pressed]}>
            {boardLoading ? (
              <ActivityIndicator size="small" color={hubColors.pipeline.fg} />
            ) : (
              <Ionicons name="refresh" size={15} color={hubColors.pipeline.fg} />
            )}
          </Pressable>
          <Pressable
            onPress={() => router.push('/pipeline' as never)}
            hitSlop={6}
            accessibilityLabel="Open the Pipeline tab"
            style={({ pressed }) => [styles.boardAction, pressed && styles.pressed]}>
            <Text style={styles.boardActionText}>Pipeline</Text>
            <Ionicons name="open-outline" size={13} color={hubColors.pipeline.fg} />
          </Pressable>
          {role?.isAdmin ? (
            <Pressable
              onPress={() => router.push('/job-editor' as never)}
              hitSlop={6}
              accessibilityLabel="New project"
              style={({ pressed }) => [styles.boardAction, styles.boardActionPrimary, pressed && styles.pressed]}>
              <Ionicons name="add" size={15} color={colors.textInverse} />
              <Text style={[styles.boardActionText, styles.boardActionTextPrimary]}>New project</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {board ? (
        <>
          <PipelineBoard
            jobs={boardJobs}
            nextDates={board.nextDates}
            money={board.money}
            artUrls={board.artUrls}
            labor={board.labor}
            model={board.model}
            isAdmin={role?.isAdmin === true}
            onChanged={() => void loadBoard()}
            onOpenJob={openJobFromBoard}
            onOpenCustomer={selectCustomerFromBoard}
          />
          {board.status === 'unavailable' ? (
            <Text style={styles.boardEmpty}>Could not load the pipeline. Refresh to retry.</Text>
          ) : board.jobs.length === 0 ? (
            <Text style={styles.boardEmpty}>No projects yet.</Text>
          ) : boardJobs.length === 0 ? (
            <Text style={styles.boardEmpty}>No project matches that search.</Text>
          ) : null}
        </>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={hubColors.pipeline.fg} />
        </View>
      )}
    </View>
  );

  const listColumn = list;

  const railBar = showRail ? (
    <CrmRail
      section={rail.section}
      collapsed={rail.collapsed}
      onSection={rail.setSection}
      onToggleCollapsed={rail.toggleCollapsed}
    />
  ) : null;
  if (inSection) {
    return (
      <View style={styles.row}>
        {railBar}
        <CrmSectionPane section={rail.section} />
      </View>
    );
  }

  if (layout === 'wide') {
    return (
      <View style={styles.row}>
        {railBar}
        <View style={[styles.col, styles.listCol]}>{listColumn}</View>
        {kind === 'jobs' ? (
          <View style={[styles.col, styles.centerCol]}>{boardPane}</View>
        ) : (
          <>
            <View style={[styles.col, styles.centerCol]}>{center}</View>
            <View style={[styles.col, styles.detailCol]}>
              {!prospectForm && detail ? detail : <View style={styles.detailEmpty} />}
            </View>
          </>
        )}
      </View>
    );
  }

  if (layout === 'medium') {
    return (
      <View style={styles.row}>
        {railBar}
        <View style={[styles.col, styles.listColMedium]}>{listColumn}</View>
        <View style={[styles.col, styles.centerCol]}>
          {kind === 'jobs' ? boardPane : detailOpen && detail && !prospectForm ? detail : center}
        </View>
      </View>
    );
  }

  // Narrow: one column at a time. The board scrolls sideways on its own.
  // Back is a ≥ 44 pt header row, plus a left-edge swipe on the phone
  // (2026-12-07; it was a 13 pt text link).
  if (kind === 'jobs') {
    return (
      <EdgeSwipeBack onBack={() => setKind('all')}>
        <View style={styles.single}>
          <BackHeader onPress={() => setKind('all')} title="Jobs board" />
          <View style={styles.single}>{boardPane}</View>
        </View>
      </EdgeSwipeBack>
    );
  }
  if (prospectForm) {
    return (
      <EdgeSwipeBack onBack={() => setAddingProspect(false)}>
        <View style={styles.single}>
          <BackHeader onPress={() => setAddingProspect(false)} title="New prospect" />
          <View style={styles.single}>{prospectForm}</View>
        </View>
      </EdgeSwipeBack>
    );
  }
  if (!selected) return <View style={styles.single}>{listColumn}</View>;
  // In the details, its own "Back to conversation" is the one way back
  // (Carson, 2026-10-09: two back buttons stacked read as clutter); the edge
  // swipe there goes back to the conversation.
  const inDetail = detailOpen && detail !== null;
  return (
    <EdgeSwipeBack onBack={inDetail ? () => setDetailOpen(false) : backToList}>
      <View style={styles.single}>
        {inDetail ? null : <BackHeader onPress={backToList} />}
        <View style={styles.single}>{inDetail ? detail : center}</View>
      </View>
    </EdgeSwipeBack>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', backgroundColor: colors.surfaceAlt },
  single: { flex: 1, backgroundColor: colors.surfaceAlt },
  // The Unassigned lens's bulk-assign bar (2026-10-07).
  assignBar: {
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  assignLabel: { color: colors.inkSoft, fontSize: 11, fontWeight: '800', textTransform: 'uppercase' },
  assignChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  assignChip: { paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: hubColors.crm.bg },
  assignChipOn: { backgroundColor: hubColors.crm.fg },
  // Phone: 44 pt targets (2026-12-07).
  assignChipLarge: { minHeight: 44, minWidth: 44, paddingHorizontal: spacing.md, justifyContent: 'center', alignItems: 'center' },
  assignChipText: { color: hubColors.crm.deep, fontSize: 12, fontWeight: '700' },
  assignChipTextOn: { color: colors.white },
  assignGo: {
    alignSelf: 'flex-start',
    backgroundColor: colors.sun,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: 6,
    minWidth: 90,
    alignItems: 'center',
  },
  assignGoText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  assignNote: { color: colors.olive, fontSize: 12, fontWeight: '700' },
  assignNoteBad: { color: colors.danger },
  col: { height: '100%' },
  listCol: { width: 320, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.line },
  listColMedium: { width: 280, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.line },
  centerCol: { flex: 1, minWidth: 0 },
  detailCol: { width: 340, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.line },
  detailEmpty: { flex: 1, backgroundColor: colors.canvas },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl, backgroundColor: colors.surfaceAlt },
  centerTitle: { color: colors.ink, fontSize: 16, fontWeight: '800', textAlign: 'center' },
  centerBody: { color: colors.inkSoft, fontSize: 13, fontWeight: '600', textAlign: 'center', lineHeight: 18, maxWidth: 360 },
  retry: { marginTop: spacing.sm, backgroundColor: colors.sun, borderRadius: 999, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  retryText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  backBar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingRight: spacing.md,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, minWidth: 44, paddingLeft: spacing.sm, paddingRight: spacing.md },
  backText: { color: hubColors.crm.fg, fontSize: 16, fontWeight: '700' },
  backTitle: { flex: 1, color: colors.ink, fontSize: 15, fontWeight: '800', textAlign: 'right' },
  pressed: { opacity: 0.6 },

  // ---- Jobs lens ----
  boardPane: { flex: 1, backgroundColor: colors.surfaceAlt, paddingTop: spacing.md },
  boardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  boardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1 },
  boardDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: hubColors.pipeline.fg },
  boardTitle: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  boardMeta: { color: colors.inkSoft, fontSize: 12, fontWeight: '600', flexShrink: 1 },
  boardActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  boardAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.pill,
    backgroundColor: hubColors.pipeline.bg,
  },
  boardActionPrimary: { backgroundColor: hubColors.pipeline.fg },
  boardActionText: { color: hubColors.pipeline.deep, fontSize: 12, fontWeight: '700' },
  boardActionTextPrimary: { color: colors.textInverse },
  boardEmpty: { color: colors.inkSoft, fontSize: 13, fontWeight: '600', textAlign: 'center', padding: spacing.lg },
});
