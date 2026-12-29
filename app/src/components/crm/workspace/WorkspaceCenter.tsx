import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { ConvertLeadSheet } from '@/components/crm/ConvertLeadSheet';
import { EditorSheet } from '@/components/contacts/EditorSheet';
import { AppointmentComposer } from '@/components/crm/workspace/Appointments';
import {
  estimatePlan,
  placeRecordCall,
  prepareEstimateJob,
  RecordActionBar,
  StageOptions,
  stageChipOf,
  TOUCH,
  type RecordAction,
} from '@/components/crm/workspace/RecordActions';

import { startProposalForRecord } from '@/components/solar/RecordSolarProposals';
import { fetchProposals } from '@/lib/solar/proposals';
import { ActivityTimeline } from '@/components/crm/workspace/ActivityTimeline';
import { EmailPane } from '@/components/crm/workspace/EmailPane';
import { NoteEntry } from '@/components/crm/workspace/NoteEntry';
import { Conversation } from '@/components/comms/Conversation';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import {
  buildTemplateVars,
  formatPhone,
  type CommsSettings,
  type MessageTemplate,
} from '@/lib/comms';
import { addCustomerNote, customerIdForLead, type CustomerJob, type CustomerNote } from '@/lib/crm';
import { type RecordEmailResult } from '@/lib/crmEmail';
import { Chip } from '@/components/ui';
import { type ActivityEvent, type ActivityKind, type WorkspaceRecord } from '@/lib/crmWorkspace';
import { useRole } from '@/lib/role';
import { useMyBrochureLink } from '@/lib/brochure';

/**
 * The middle column: the relationship's communication, three ways. Wide
 * layouts show all three at once (2026-12-28); the phone keeps tabs.
 *
 *   Conversation — the existing SMS/call thread and composer
 *                  (`components/comms/Conversation`, the same component the
 *                  Phone section and the customer record render), or — the
 *                  Email side of the switch — the record's Gmail threads,
 *                  read live from the caller's own mailbox with reply and
 *                  compose (`EmailPane`, Phase 7).
 *   Activity     — the unified timeline: texts, calls, notes, jobs, money,
 *                  all in one chronology.
 *   Notes        — the internal notes, with a box to add one.
 *
 * Pattern: Chatwoot's ConversationView + channel switch, with Twenty's
 * timeline as a sibling tab rather than interleaved into the chat — mixing
 * "Invoice sent" cards into text bubbles was the thing GoHighLevel gets
 * wrong for this crew.
 */

type Pane = 'conversation' | 'activity' | 'notes';
type Channel = 'sms' | 'email';

/**
 * Activity lenses (Phase 8). Forty-five rows for a long customer is a wall;
 * Twenty's timeline solves it with per-type filters, so: one chip per group
 * that actually has rows, counts on the chips, "All" first.
 */
type ActivityFilter = 'all' | 'comms' | 'email' | 'money' | 'jobs' | 'notes' | 'followups';
const ACTIVITY_GROUPS: { key: Exclude<ActivityFilter, 'all'>; label: string; kinds: ActivityKind[] }[] = [
  { key: 'comms', label: 'Texts & calls', kinds: ['sms_in', 'sms_out', 'call'] },
  { key: 'email', label: 'Email', kinds: ['email_in', 'email_out'] },
  { key: 'money', label: 'Money', kinds: ['estimate', 'contract', 'invoice', 'payment'] },
  { key: 'jobs', label: 'Jobs', kinds: ['job_created', 'job_scheduled', 'job_completed', 'job_stage'] },
  { key: 'notes', label: 'Notes', kinds: ['note'] },
  { key: 'followups', label: 'Tasks & visits', kinds: ['task_added', 'task_done', 'appointment', 'lead_created', 'lead_status'] },
];

/** One of the three boxes a wide layout shows at once: a title row over its pane. */
function PaneBox({
  title,
  right,
  grow,
  minHeight = 0,
  children,
}: {
  title: string;
  right?: ReactNode;
  grow: number;
  minHeight?: number;
  children: ReactNode;
}) {
  return (
    <View style={[styles.box, { flex: grow, minHeight }]}>
      <View style={styles.boxHead}>
        <Text style={styles.boxTitle} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
        {right}
      </View>
      <View style={styles.boxBody}>{children}</View>
    </View>
  );
}

export function WorkspaceCenter({
  record,
  settings,
  templates,
  tech,
  notes,
  notesAvailable,
  events,
  loading,
  email,
  onNotesChanged,
  onEmailChanged,
  onRecordChanged,
  onOpenDetail,
  ownerNote = null,
  focus = null,
  compact = false,
  job = null,
  reps = [],
  canEditStage = false,
  onAppointmentsChanged,
  onEstimateReady,
}: {
  record: WorkspaceRecord;
  settings: CommsSettings | null;
  templates: MessageTemplate[];
  tech: string | null;
  notes: CustomerNote[];
  notesAvailable: boolean;
  events: ActivityEvent[];
  loading: boolean;
  /** The record's Gmail threads (null while loading). */
  email: RecordEmailResult | null;
  onNotesChanged: () => void;
  onEmailChanged: () => void;
  /** The record itself changed (a lead's notes) — reload the list too. */
  onRecordChanged?: () => void;
  /** Narrow layouts: the detail column lives behind this. */
  onOpenDetail?: () => void;
  /** Someone else's lead (admins / sales managers, 2026-10-07): whose it is. */
  ownerNote?: string | null;
  /** A deep link asked for this record's texts / email (notification taps). */
  focus?: { channel: 'sms' | 'email'; nonce: number } | null;
  /**
   * Phone layout (2026-12-07): the call / details buttons leave the header
   * for a sticky bottom action bar (Call · Text · Note · Book · Stage ·
   * Estimate) and a stage chip sits under the name. Wide layouts unchanged.
   */
  compact?: boolean;
  /** The customer's current job as loaded for the detail panel (stage sheet). */
  job?: CustomerJob | null;
  reps?: { email: string; name: string }[];
  /** Admins may move a job's stage. */
  canEditStage?: boolean;
  onAppointmentsChanged?: () => void;
  /** Estimate: a lead was converted (customerId) and the builder is opening. */
  onEstimateReady?: (customerId: string | null) => void;
}) {
  const router = useRouter();
  // SALES (2026-10-05). Texts and calls, from the rep's own number (B3): the
  // Conversation pane is theirs, SMS only — the company mailbox is not. No
  // "open full record": the record screens are outside the CRM a sales login
  // is kept in.
  const role = useRole();
  const isSales = role?.isSales === true;
  const isAdmin = role?.isAdmin === true;
  const myEmail = role?.email?.toLowerCase() ?? null;
  const [pane, setPane] = useState<Pane>('conversation');
  const [rawChannel, setChannel] = useState<Channel>('sms');
  const channel: Channel = isSales ? 'sms' : rawChannel;
  useEffect(() => {
    if (!focus) return;
    setPane('conversation');
    setChannel(focus.channel as Channel);
  }, [focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // A BOOKED lead's texts file under the customer record the booking made
  // (inbound and outbound both prefer a customer with that number), so its
  // conversation is that customer's thread — the rep can read it
  // (msg_sales_select); the record itself stays hidden from them until paid.
  // Converted leads too (2026-12-13): `leads.converted_customer_id` first,
  // then the booked job's customer. The customer thread (lib/comms
  // fetchThread) also pulls in this lead's own earlier rows, so the whole
  // history shows even before the backfill migration has run.
  const bookedLeadId = record.kind === 'lead' ? record.id : null;
  const bookedJobId = record.kind === 'lead' ? (record.lead?.converted_job_id ?? null) : null;
  const bookedStatus = record.kind === 'lead' ? (record.lead?.status ?? null) : null;
  const [bookedCustomerId, setBookedCustomerId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setBookedCustomerId(null);
    if (!bookedLeadId || (!bookedJobId && bookedStatus !== 'won')) return;
    void customerIdForLead({ id: bookedLeadId, converted_job_id: bookedJobId }).then((id) => {
      if (!cancelled) setBookedCustomerId(id);
    });
    return () => {
      cancelled = true;
    };
  }, [bookedLeadId, bookedJobId, bookedStatus]);
  const [emailThreadId, setEmailThreadId] = useState<string | null>(null);
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');

  const groupCounts = useMemo(() => {
    const counts = new Map<ActivityFilter, number>();
    for (const g of ACTIVITY_GROUPS) counts.set(g.key, events.filter((e) => g.kinds.includes(e.kind)).length);
    return counts;
  }, [events]);
  const filteredEvents = useMemo(() => {
    if (activityFilter === 'all') return events;
    const kinds = ACTIVITY_GROUPS.find((g) => g.key === activityFilter)?.kinds ?? [];
    return events.filter((e) => kinds.includes(e.kind));
  }, [events, activityFilter]);
  const emailCount = email?.status === 'ok' ? email.threads.length : 0;
  const [centerWidth, setCenterWidth] = useState(700);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const smsReady = settings?.smsEnabled === true;
  const phone = record.phoneE164;
  const brochureLink = useMyBrochureLink();
  const templateVars = buildTemplateVars({
    brochureLink,
    customer: record.customer ?? (record.lead ? { name: record.lead.name, address: record.lead.address } : null),
    job: record.currentJob
      ? { job_number: record.currentJob.job_number, address: null, scheduled_for: record.currentJob.scheduled_for }
      : null,
    settings,
    tech,
  });

  const openRecord = () => router.push({ pathname: '/crm/[id]', params: { id: record.id } });

  // Routing lives in RecordActions.placeRecordCall (shared with the list's
  // swipe actions): the in-app call screen — the company line, or the rep's
  // own Twilio number — and never a rep's personal dialer.
  const call = () => {
    if (!phone) return;
    setCallNotice(placeRecordCall(record, { isSales, router }));
  };

  const [callNotice, setCallNotice] = useState<string | null>(null);
  // Phone action bar sheets (2026-12-07).
  const [sheet, setSheet] = useState<'note' | 'stage' | 'book' | 'estimate' | null>(null);
  const [estimateBusy, setEstimateBusy] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  useEffect(() => {
    setCallNotice(null);
    setSheet(null);
    setEstimateError(null);
  }, [record.key]);

  const stageChip = compact ? stageChipOf(record, job, { isSales, canEditStage }) : null;

  const openEstimate = async (confirmed: boolean) => {
    const plan = estimatePlan(record);
    if (plan.kind !== 'direct' && !confirmed) {
      setEstimateError(null);
      setSheet('estimate');
      return;
    }
    setEstimateBusy(true);
    setEstimateError(null);
    const result = await prepareEstimateJob(record);
    setEstimateBusy(false);
    if (!result.ok) {
      setEstimateError(result.message);
      setSheet('estimate');
      return;
    }
    setSheet(null);
    if (plan.kind !== 'direct') onEstimateReady?.(result.customerId);
    router.push({ pathname: '/document-builder', params: { jobId: result.jobId, type: 'estimate' } } as never);
  };

  // Solar proposal (2026-12-14): the record's newest proposal, or a new one
  // prefilled from the record. Every proposal is listed on the details panel.
  const [solarBusy, setSolarBusy] = useState(false);
  const openSolar = async () => {
    setSolarBusy(true);
    const existing = await fetchProposals(
      record.kind === 'lead' ? { leadId: record.id } : { customerId: record.id, leadId: record.lead?.id },
    );
    const latest = existing.ok ? existing.rows[0] : undefined;
    const target = latest ? { ok: true as const, id: latest.id } : await startProposalForRecord(record);
    setSolarBusy(false);
    if (!target.ok) {
      setCallNotice(target.message);
      return;
    }
    router.push({ pathname: '/solar/[id]', params: { id: target.id } } as never);
  };

  const book = () => {
    if (record.kind === 'lead') {
      setSheet('book');
    } else if (record.currentJob) {
      // Customers: the schedule lives on the job screen.
      router.push({ pathname: '/job/[id]', params: { id: record.currentJob.id } });
    } else {
      router.push({ pathname: '/job-editor', params: { customerId: record.id } } as never);
    }
  };

  const actions: RecordAction[] = [
    { key: 'call', label: 'Call', icon: 'call', onPress: call, disabled: !phone, primary: Boolean(phone) },
    {
      key: 'text',
      label: 'Text',
      icon: 'chatbubble-ellipses-outline',
      onPress: () => {
        setPane('conversation');
        setChannel('sms');
      },
      disabled: !phone,
    },
    { key: 'note', label: 'Note', icon: 'create-outline', onPress: () => setSheet('note') },
    { key: 'book', label: 'Book', icon: 'calendar-outline', onPress: book },
    {
      key: 'stage',
      label: 'Stage',
      icon: 'flag-outline',
      onPress: () => setSheet('stage'),
      disabled: !stageChip?.editable,
    },
    ...(isAdmin
      ? [{ key: 'estimate', label: 'Estimate', icon: 'document-text-outline', onPress: () => void openEstimate(false), busy: estimateBusy } as RecordAction]
      : []),
    ...(isAdmin || isSales
      ? [{ key: 'solar', label: 'Solar', icon: 'sunny-outline', onPress: () => void openSolar(), busy: solarBusy } as RecordAction]
      : []),
  ];

  const submitNote = async () => {
    const body = noteDraft.trim();
    if (!body) return;
    setSavingNote(true);
    setNoteError(null);
    const result =
      record.kind === 'customer'
        ? await addCustomerNote({ customerId: record.id, body, jobId: record.currentJob?.id ?? null })
        : await addCustomerNote({ leadId: record.id, body });
    setSavingNote(false);
    if (result.ok) {
      setNoteDraft('');
      setSheet((s) => (s === 'note' ? null : s));
      onNotesChanged();
    } else {
      setNoteError(result.message);
    }
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.headerBody}>
        <Text style={styles.headerName} numberOfLines={1}>
          {record.name}
        </Text>
        <Text style={styles.headerMeta} numberOfLines={1}>
          {record.kind === 'lead' ? 'Lead' : 'Customer'}
          {phone ? ` · ${formatPhone(phone)}` : ' · no phone on file'}
          {record.currentJob ? ` · ${record.currentJob.job_number ?? record.currentJob.name}` : ''}
        </Text>
        {stageChip ? (
          <Pressable
            onPress={() => setSheet('stage')}
            disabled={!stageChip.editable}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="button"
            accessibilityLabel={stageChip.editable ? `Stage: ${stageChip.label}. Change` : `Stage: ${stageChip.label}`}
            style={({ pressed }) => [styles.stageChip, { backgroundColor: stageChip.bg }, pressed && styles.pressed]}>
            <Text style={[styles.stageChipText, { color: stageChip.fg }]} numberOfLines={1}>
              {stageChip.label}
            </Text>
            {stageChip.editable ? <Ionicons name="chevron-down" size={13} color={stageChip.fg} /> : null}
          </Pressable>
        ) : null}
      </View>
      {compact ? null : (
        <Pressable
          onPress={call}
          disabled={!phone}
          accessibilityLabel="Call"
          style={({ pressed }) => [styles.headerButton, !phone && styles.headerButtonMuted, pressed && styles.pressed]}>
          <Ionicons name="call" size={15} color={phone ? colors.textOnAction : colors.inkSoft} />
        </Pressable>
      )}
      {/* A lead's page behind this arrow moved into the Lead section of the
          right column (2026-12-28); a customer still has a full record. */}
      {isSales || record.kind === 'lead' ? null : (
        <Pressable
          onPress={openRecord}
          accessibilityLabel="Open full record"
          style={({ pressed }) => [styles.headerButton, compact && styles.headerButtonLarge, styles.headerButtonSecondary, pressed && styles.pressed]}>
          <Ionicons name="open-outline" size={compact ? 19 : 15} color={crmBrand.fg} />
        </Pressable>
      )}
      {onOpenDetail ? (
        <Pressable
          onPress={onOpenDetail}
          accessibilityLabel="Details"
          style={({ pressed }) => [styles.headerButton, compact && styles.headerButtonLarge, styles.headerButtonSecondary, pressed && styles.pressed]}>
          <Ionicons name="information-circle-outline" size={compact ? 22 : 17} color={crmBrand.fg} />
        </Pressable>
      ) : null}
    </View>
  );

  const callBanner = callNotice ? <Text style={styles.callNotice}>{callNotice}</Text> : null;

  const tabs = compact ? (
    // Phone (2026-12-07): a 44 pt segmented control; SMS | Email under it.
    <View style={styles.segmentWrap}>
      <View style={styles.segment} accessibilityRole="tablist">
        {(
          [
            ['conversation', 'Messages'],
            ['activity', `Activity${events.length ? ` ${events.length}` : ''}`],
            ['notes', `Notes${notes.length ? ` ${notes.length}` : ''}`],
          ] as [Pane, string][]
        ).map(([key, label]) => (
          <Pressable
            key={key}
            onPress={() => setPane(key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: pane === key }}
            style={({ pressed }) => [styles.segmentItem, pane === key && styles.segmentItemOn, pressed && styles.pressed]}>
            <Text style={[styles.segmentText, pane === key && styles.segmentTextOn]} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>
      {pane === 'conversation' && !isSales ? (
        <View style={[styles.segment, styles.segmentSmall]}>
          {(['sms', 'email'] as Channel[]).map((c) => (
            <Pressable
              key={c}
              onPress={() => setChannel(c)}
              accessibilityRole="tab"
              accessibilityState={{ selected: channel === c }}
              style={({ pressed }) => [styles.segmentItem, channel === c && styles.segmentItemOn, pressed && styles.pressed]}>
              <Text style={[styles.segmentText, channel === c && styles.segmentTextOn]}>
                {c === 'sms' ? 'SMS' : `Email${emailCount ? ` ${emailCount}` : ''}`}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  ) : null;

  // SMS | Email, on the Conversation pane's own title row (wide layouts).
  const channelSwitch = isSales ? null : (
    <View style={styles.channelSwitch} accessibilityRole="tablist">
      {(['sms', 'email'] as Channel[]).map((c) => (
        <Pressable
          key={c}
          onPress={() => setChannel(c)}
          accessibilityRole="tab"
          accessibilityState={{ selected: channel === c }}
          style={({ pressed }) => [styles.channel, channel === c && styles.channelActive, pressed && styles.pressed]}>
          <Text style={[styles.channelText, channel === c && styles.channelTextActive]}>
            {c === 'sms' ? 'SMS' : `Email${emailCount ? ` ${emailCount}` : ''}`}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  const conversationPane =
      channel === 'email' ? (
        <EmailPane
          key={record.key}
          record={record}
          email={email}
          openThreadId={emailThreadId}
          onOpenThread={setEmailThreadId}
          onChanged={onEmailChanged}
        />
      ) : !phone && record.kind === 'lead' ? (
        <View style={styles.center}>
          <Ionicons name="chatbubbles-outline" size={22} color={colors.inkSoft} />
          <Text style={styles.emptyTitle}>No phone number on this lead</Text>
          <Text style={styles.emptyBody}>Add one in the details panel and the thread appears here.</Text>
        </View>
      ) : (
        <Conversation
          key={record.key}
          brand
          target={
            record.kind === 'customer'
              ? { customerId: record.id, phone }
              : bookedCustomerId
                ? { customerId: bookedCustomerId, leadId: record.id, phone }
                : { leadId: record.id, phone }
          }
          name={record.name}
          smsReady={smsReady && Boolean(phone)}
          optedOut={record.optedOut}
          optedOutAt={record.optedOutAt ?? record.customer?.sms_opt_out_at ?? null}
          jobId={record.currentJob?.id ?? null}
          templates={templates}
          templateVars={templateVars}
          banner={
            ownerNote ? (
              <View style={styles.ownerNote}>
                <Ionicons name="person-circle-outline" size={15} color={colors.amberDeep} />
                <Text style={styles.ownerNoteText}>{ownerNote}</Text>
              </View>
            ) : undefined
          }
        />
      );

  const groups = ACTIVITY_GROUPS.filter((g) => (groupCounts.get(g.key) ?? 0) > 0);
  const activityPane = (
      <View style={styles.activity}>
        {groups.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterScroll}
            contentContainerStyle={styles.filterRow}>
            <Chip label={`All ${events.length}`} tone="olive" selected={activityFilter === 'all'} onPress={() => setActivityFilter('all')} />
            {groups.map((g) => (
              <Chip
                key={g.key}
                label={`${g.label} ${groupCounts.get(g.key) ?? 0}`}
                tone="olive"
                selected={activityFilter === g.key}
                onPress={() => setActivityFilter(activityFilter === g.key ? 'all' : g.key)}
              />
            ))}
          </ScrollView>
        ) : null}
        <ActivityTimeline
          events={filteredEvents}
          onOpenEmail={(threadId) => {
            setEmailThreadId(threadId);
            setChannel('email');
            setPane('conversation');
          }}
          emptyText={
            activityFilter !== 'all'
              ? 'Nothing of that kind yet.'
              : record.kind === 'lead'
                ? 'Nothing beyond the lead being created. Texts, calls and notes will show here.'
                : 'Nothing has happened with this customer yet.'
          }
        />
      </View>
  );

  const notesPane = (
      // iOS-only keyboard insets, as in DetailPanel: the iPhone app shows the
      // workspace to admins since 2026-10-05.
      <ScrollView
        style={styles.notes}
        contentContainerStyle={styles.notesContent}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets>
        {/* Notes are ENTRIES for leads and customers alike (2026-10-09):
            add one here; each has its author, date and time, and Edit /
            Delete for its author or an admin (components/.../NoteEntry). */}
        <View style={styles.noteBox}>
          <TextInput
            value={noteDraft}
            onChangeText={setNoteDraft}
            placeholder={
              record.kind === 'customer' ? 'Gate code, dog, who to call…' : 'What they said, who to ask for, best time to call…'
            }
            placeholderTextColor={colors.inkSoft}
            multiline
            textAlignVertical="top"
            style={styles.noteInput}
          />
          <View style={styles.noteActions}>
            {noteError ? <Text style={styles.noteError}>{noteError}</Text> : <View />}
            <Pressable
              onPress={() => void submitNote()}
              disabled={savingNote || !noteDraft.trim()}
              style={({ pressed }) => [styles.noteSave, (pressed || savingNote || !noteDraft.trim()) && styles.pressed]}>
              {savingNote ? <ActivityIndicator color={colors.textOnAction} size="small" /> : <Text style={styles.noteSaveText}>Add note</Text>}
            </Pressable>
          </View>
        </View>
        {record.kind === 'customer' && record.customer?.notes ? (
          <View style={[styles.noteCard, styles.notePinned]}>
            <Text style={styles.noteBody}>{record.customer.notes}</Text>
            <Text style={styles.noteMeta}>General notes on the customer record</Text>
          </View>
        ) : null}
        {!notesAvailable ? <Text style={styles.emptyBody}>Notes could not be loaded right now.</Text> : null}
        {notes.map((n) => (
          <NoteEntry
            key={n.id}
            note={n}
            canChange={isAdmin || (!!myEmail && n.author_email.toLowerCase() === myEmail)}
            onChanged={onNotesChanged}
          />
        ))}
        {notesAvailable && notes.length === 0 && !(record.kind === 'customer' && record.customer?.notes) ? (
          <Text style={styles.emptyBody}>No notes yet.</Text>
        ) : null}
      </ScrollView>
  );

  // Wide layouts (2026-12-28, Devon: "see the conversation, activity and notes
  // all at the same time"). The room is this column's own width, not the
  // window's: the rail and the side columns take different amounts of it.
  const arrangement = centerWidth >= 820 ? 'beside' : centerWidth >= 520 ? 'below' : 'stacked';
  const conversationBox = (
    <PaneBox title="Conversation" right={channelSwitch} grow={3} minHeight={arrangement === 'stacked' ? 340 : 0}>
      {conversationPane}
    </PaneBox>
  );
  const activityBox = (
    <PaneBox title={`Activity${events.length ? ` · ${events.length}` : ''}`} grow={2} minHeight={arrangement === 'stacked' ? 240 : 0}>
      {activityPane}
    </PaneBox>
  );
  const notesBox = (
    <PaneBox title={`Notes${notes.length ? ` · ${notes.length}` : ''}`} grow={2} minHeight={arrangement === 'stacked' ? 240 : 0}>
      {notesPane}
    </PaneBox>
  );

  let body: ReactNode;
  if (loading) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={crmBrand.fg} />
      </View>
    );
  } else if (compact) {
    body = pane === 'conversation' ? conversationPane : pane === 'activity' ? activityPane : notesPane;
  } else if (arrangement === 'beside') {
    body = (
      <View style={styles.beside}>
        {conversationBox}
        <View style={styles.sideStack}>
          {activityBox}
          {notesBox}
        </View>
      </View>
    );
  } else if (arrangement === 'below') {
    body = (
      <View style={styles.stack}>
        {conversationBox}
        <View style={styles.lowerRow}>
          {activityBox}
          {notesBox}
        </View>
      </View>
    );
  } else {
    // One narrow column: each box keeps a usable height, and a short window
    // scrolls the column instead of squeezing the messages out of it.
    body = (
      <ScrollView style={styles.flex} contentContainerStyle={styles.narrowStack}>
        {conversationBox}
        {activityBox}
        {notesBox}
      </ScrollView>
    );
  }

  const estimateStep = estimatePlan(record);
  const sheets = compact ? (
    <>
      <EditorSheet visible={sheet === 'note'} title={`Note on ${record.name}`} onClose={() => setSheet(null)}>
        <TextInput
          value={noteDraft}
          onChangeText={setNoteDraft}
          placeholder={
            record.kind === 'customer' ? 'Gate code, dog, who to call…' : 'What they said, who to ask for, best time to call…'
          }
          placeholderTextColor={colors.inkSoft}
          multiline
          autoFocus
          textAlignVertical="top"
          style={[styles.noteInput, styles.noteInputSheet]}
        />
        {noteError ? <Text style={styles.noteError}>{noteError}</Text> : null}
        <Pressable
          onPress={() => void submitNote()}
          disabled={savingNote || !noteDraft.trim()}
          style={({ pressed }) => [styles.sheetPrimary, (pressed || savingNote || !noteDraft.trim()) && styles.pressed]}>
          {savingNote ? <ActivityIndicator color={colors.textOnAction} size="small" /> : <Text style={styles.sheetPrimaryText}>Save note</Text>}
        </Pressable>
      </EditorSheet>
      <EditorSheet
        visible={sheet === 'stage'}
        title={record.kind === 'lead' ? 'Lead status' : `Stage${record.currentJob?.job_number ? ` · ${record.currentJob.job_number}` : ''}`}
        onClose={() => setSheet(null)}>
        <StageOptions
          record={record}
          job={job}
          isSales={isSales}
          onDone={() => {
            setSheet(null);
            onRecordChanged?.();
          }}
          onConverted={
            isAdmin
              ? (customerId) => {
                  setSheet(null);
                  onEstimateReady?.(customerId);
                }
              : undefined
          }
        />
      </EditorSheet>
      {record.kind === 'lead' && isAdmin ? (
        <ConvertLeadSheet
          visible={sheet === 'estimate' && estimateStep.kind === 'convert'}
          lead={record}
          projectRequired
          onClose={() => setSheet(null)}
          onDone={(r) => {
            setSheet(null);
            onEstimateReady?.(r.customerId);
            // No job id = the project failed; the box already said why.
            if (r.jobId) {
              router.push({ pathname: '/document-builder', params: { jobId: r.jobId, type: 'estimate' } } as never);
            }
          }}
        />
      ) : null}
      {record.kind === 'lead' ? (
        <EditorSheet visible={sheet === 'book'} title={`Book with ${record.name}`} onClose={() => setSheet(null)}>
          <AppointmentComposer
            leadId={record.id}
            reps={reps}
            myEmail={myEmail}
            defaultAssignee={record.lead?.assigned_to ?? null}
            onAdded={() => {
              setSheet(null);
              onAppointmentsChanged?.();
            }}
            onCancel={() => setSheet(null)}
          />
        </EditorSheet>
      ) : null}
      <EditorSheet visible={sheet === 'estimate' && estimateStep.kind !== 'convert'} title="Create estimate" onClose={() => setSheet(null)}>
        <Text style={styles.sheetBody}>
          {estimateStep.kind === 'newJob'
            ? `${record.name} has no project yet. Open one at Pending Estimate and start its estimate?`
            : 'Opening the estimate…'}
        </Text>
        {estimateError ? <Text style={styles.noteError}>{estimateError}</Text> : null}
        <Pressable
          onPress={() => void openEstimate(true)}
          disabled={estimateBusy}
          style={({ pressed }) => [styles.sheetPrimary, (pressed || estimateBusy) && styles.pressed]}>
          {estimateBusy ? (
            <ActivityIndicator color={colors.textOnAction} size="small" />
          ) : (
            <Text style={styles.sheetPrimaryText}>Create estimate</Text>
          )}
        </Pressable>
        <Pressable onPress={() => setSheet(null)} style={({ pressed }) => [styles.sheetSecondary, pressed && styles.pressed]}>
          <Text style={styles.sheetSecondaryText}>Cancel</Text>
        </Pressable>
      </EditorSheet>
    </>
  ) : null;

  return (
    <View style={styles.column}>
      {header}
      {callBanner}
      {tabs}
      <View style={styles.paneBody} onLayout={(e) => setCenterWidth(Math.round(e.nativeEvent.layout.width))}>
        {body}
      </View>
      {compact ? <RecordActionBar actions={actions} /> : null}
      {sheets}
    </View>
  );
}

const styles = StyleSheet.create({
  column: { flex: 1, backgroundColor: colors.cream },
  activity: { flex: 1 },
  filterScroll: { flexGrow: 0 },
  filterRow: { flexDirection: 'row', gap: spacing.xs, paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  headerBody: { flex: 1, gap: 1 },
  headerName: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  headerMeta: { color: colors.inkSoft, fontSize: 12, fontWeight: '600' },
  headerButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.sun,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerButtonSecondary: { backgroundColor: crmBrand.bg },
  headerButtonLarge: { width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2 },
  stageChip: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
    minHeight: 28,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.pill,
    maxWidth: '100%',
  },
  stageChipText: { fontSize: 13, fontWeight: '800' },
  segmentWrap: {
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  segment: {
    flexDirection: 'row',
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    padding: 2,
  },
  segmentSmall: { alignSelf: 'stretch' },
  segmentItem: { flex: 1, minHeight: TOUCH - 4, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm - 2, paddingHorizontal: 4 },
  segmentItemOn: { backgroundColor: colors.oliveSoft },
  segmentText: { color: colors.inkSoft, fontSize: 14, fontWeight: '700' },
  segmentTextOn: { color: colors.oliveDeep },
  noteInputSheet: { minHeight: 120, fontSize: 16 },
  sheetBody: { color: colors.ink, fontSize: 15, fontWeight: '500', lineHeight: 21 },
  sheetPrimary: {
    minHeight: TOUCH + 4,
    backgroundColor: colors.sun,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  sheetPrimaryText: { color: colors.textOnAction, fontSize: 16, fontWeight: '800' },
  sheetSecondary: { minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  sheetSecondaryText: { color: colors.inkSoft, fontSize: 15, fontWeight: '700' },
  headerButtonMuted: { backgroundColor: colors.surfaceSunk },
  beside: { flex: 1, flexDirection: 'row', gap: spacing.sm, padding: spacing.sm },
  sideStack: { flex: 2, minWidth: 0, gap: spacing.sm },
  stack: { flex: 1, gap: spacing.sm, padding: spacing.sm },
  flex: { flex: 1 },
  narrowStack: { flexGrow: 1, gap: spacing.sm, padding: spacing.sm },
  lowerRow: { flex: 2, flexDirection: 'row', gap: spacing.sm, minHeight: 0 },
  // minWidth / minHeight 0 let a box shrink to its share so it scrolls inside.
  box: {
    minWidth: 0,
    minHeight: 0,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.canvas,
    overflow: 'hidden',
  },
  boxHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    minHeight: 40,
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    backgroundColor: crmBrand.bg,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderStrong,
  },
  boxTitle: { flexShrink: 1, color: crmBrand.deep, fontSize: 14, fontWeight: '800' },
  boxBody: { flex: 1, minHeight: 0 },
  channelSwitch: {
    flexDirection: 'row',
    backgroundColor: colors.canvas,
    borderRadius: radii.pill,
    padding: 2,
    borderWidth: 1,
    borderColor: colors.line,
  },
  channel: { paddingHorizontal: spacing.sm + 2, paddingVertical: 4, borderRadius: radii.pill },
  channelActive: { backgroundColor: crmBrand.fg },
  channelText: { color: colors.inkSoft, fontSize: 12, fontWeight: '800' },
  channelTextActive: { color: colors.textInverse },
  paneBody: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.lg },
  emptyTitle: { color: colors.ink, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  emptyBody: { color: colors.inkSoft, fontSize: 13, fontWeight: '600', textAlign: 'center', lineHeight: 18 },
  notes: { flex: 1 },
  notesContent: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  noteBox: { backgroundColor: colors.surface, borderRadius: radii.md, padding: spacing.sm, gap: spacing.sm },
  noteInput: {
    minHeight: 64,
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.sm + 2,
    color: colors.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  noteActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  noteError: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  callNotice: { color: colors.danger, fontSize: 12, fontWeight: '700', paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  noteSave: { backgroundColor: colors.sun, borderRadius: radii.pill, paddingHorizontal: spacing.md, paddingVertical: 6, minWidth: 90, alignItems: 'center' },
  noteSaveText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  noteCard: { backgroundColor: colors.surface, borderRadius: radii.md, padding: spacing.md, gap: spacing.xs },
  notePinned: { backgroundColor: colors.amberSoft },
  noteBody: { color: colors.ink, fontSize: 14, fontWeight: '500', lineHeight: 20 },
  noteMeta: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  pressed: { opacity: 0.6 },
  ownerNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    backgroundColor: colors.amberSoft,
  },
  ownerNoteText: { flex: 1, color: colors.amberDeep, fontSize: 12, fontWeight: '700' },
});
