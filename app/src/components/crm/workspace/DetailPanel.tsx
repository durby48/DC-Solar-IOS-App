import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { CustomerContacts } from '@/components/contacts/CustomerContacts';
import { AppointmentComposer, AppointmentItem } from '@/components/crm/workspace/Appointments';
import { CurrentJobCard, StagePillControl } from '@/components/crm/workspace/CurrentJobCard';
import { BookVisitForm, VisitCard } from '@/components/crm/workspace/ServiceVisit';
import { RecordMiniMap } from '@/components/map/RecordMiniMap';
import { RecordSolarProposals } from '@/components/solar/RecordSolarProposals';
import { IntakeAnswers, LeadConversion } from '@/components/crm/workspace/LeadIntake';
import { openPanel, PanelSection } from '@/components/crm/workspace/PanelSection';
import { ConvertLeadSheet } from '@/components/crm/ConvertLeadSheet';
import { RecordTags } from '@/components/crm/workspace/RecordTags';
import { FieldMenuRow, FieldSelect } from '@/components/crm/workspace/FieldSelect';
import { ScriptPanel } from '@/components/crm/workspace/ScriptPanel';
import { TaskComposer } from '@/components/crm/workspace/TaskComposer';
import { TaskItem } from '@/components/crm/workspace/TaskItem';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import { type Assignment } from '@/lib/assignments';
import { formatPhone } from '@/lib/comms';
import { updateCustomer, type CustomerFinanceRow, type CustomerJob } from '@/lib/crm';
import { type CrmTag } from '@/lib/crmTags';
import { LEAD_STATUS_LABEL, type WorkspaceRecord } from '@/lib/crmWorkspace';
import { planSummary } from '@/lib/servicePlans';
import { type CustomerDocument } from '@/lib/customers';
import { todayISO } from '@/lib/dates';
import { isUpcoming, type LeadAppointment } from '@/lib/leadAppointments';
import { updateLead } from '@/lib/leads';
import { useRole } from '@/lib/role';
import { TEMPERATURE_META, TEMPERATURES, type LeadTemperature } from '@/lib/leadTemperature';
import {
  assignLead,
  removeLeads,
  removeSummary,
  setLeadCommercial,
  setLeadStatus,
  setLeadTemperature,
  VISIT_DRIVEN_STATUSES,
  type LeadStatus,
} from '@/lib/sales';
import { type Task } from '@/lib/tasks';
import { firstName, personName } from '@/lib/staffNames';
import { lastHailLabel } from '@/lib/storms';

/**
 * SALES VIEW (2026-10-05). A sales rep works a lead New → Contacted →
 * Interested, or closes it out with a reason; Estimating and Won are the
 * admins' side (projections, conversion into a customer and a job). The
 * four contact fields are what a visit cannot be booked without.
 */
// Not interested sits right after Interested (Carson, 2026-10-08).
export const SALES_STATUSES: LeadStatus[] = ['new', 'contacted', 'interested', 'lost', 'scheduled', 'visit_done'];
export const ADMIN_STATUSES: LeadStatus[] = ['new', 'contacted', 'interested', 'lost', 'scheduled', 'visit_done', 'estimating', 'won'];
/** A lead in one of these can be booked (B1); the database re-checks. */
const BOOKABLE: readonly LeadStatus[] = ['new', 'contacted', 'interested'];
export const SALES_STATUS_LABEL: Partial<Record<LeadStatus, string>> = { new: 'Prospect', lost: 'Not interested' };
/** Quick picks in the Panels dropdown; the box takes any exact count. */
const PANEL_PICKS = [20, 50, 100, 150, 200, 250, 300, 500];

/** Which commercial tiers a building's panel count allows (2026-10-12). */
function commercialHint(panels: number | null): string {
  if (!panels) return 'Commercial: Bronze $999 up to 100 panels · Silver $1,499 up to 250 · Gold $1,999 any size.';
  if (panels <= 100) return 'Commercial: Bronze $999, Silver $1,499 or Gold $1,999 a year.';
  if (panels <= 250) return 'Commercial: Silver $1,499 or Gold $1,999 a year.';
  return 'Commercial: Gold $1,999 a year (over 250 panels).';
}

const REQUIRED_FIELDS = [
  ['name', 'Name'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['address', 'Address'],
] as const;

/**
 * The right column: the record's facts, editable in place.
 *
 * Contact, then the CURRENT JOB as a card of its own with its stage as a
 * live control (Phase 8 — `CurrentJobCard`, writes through `updateJobStage`
 * exactly like the Pipeline), lead funnel (status chips write straight
 * through `setLeadStatus`, the rep picker through `assignLead` — the same
 * functions the Sales tab uses), the money rollup where the caller may see
 * money, follow-up tasks (open ones, tick to close, add inline — Phase 5),
 * the OTHER jobs behind a disclosure so history stays one tap away without
 * burying the present, and files. What is not built yet says so. No faked
 * panels.
 *
 * Pattern: Chatwoot's ContactPanel / Twenty's editable field panel — small
 * label-over-value rows, an Edit toggle that turns the section into inputs,
 * Save/Cancel, nothing modal.
 *
 * 2026-09-12: the "Other jobs" rows carry the same live stage control as the
 * current job (`StagePillControl`), so every job on the record can be moved
 * from here.
 *
 * 2026-12-28 (Devon): every section is a drop-down (`PanelSection`), the two
 * CRM tags sit on top (`RecordTags`), and the lead's intake form, projections
 * and Convert live in the Lead section (`LeadIntake`) instead of on a page
 * behind an arrow.
 */

function money(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

function shortDate(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function Fact({ label, value, muted }: { label: string; value: string | null | undefined; muted?: boolean }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.factLabel}>{label}</Text>
      <Text style={[styles.factValue, (!value || muted) && styles.factMuted]} numberOfLines={3} selectable>
        {value || '—'}
      </Text>
    </View>
  );
}

export function DetailPanel({
  record,
  jobs,
  finance,
  documents,
  assignments,
  reps,
  canAssign = false,
  hasMoney,
  tasks,
  appointments,
  myEmail,
  canEditStage = false,
  tags,
  onTagCreated,
  onConverted,
  onChanged,
  onTasksChanged,
  onAppointmentsChanged,
  onClose,
}: {
  record: WorkspaceRecord;
  jobs: CustomerJob[];
  finance: CustomerFinanceRow[];
  documents: CustomerDocument[];
  assignments: Assignment[];
  reps: { email: string; name: string }[];
  /** Admins + sales managers may change a lead's owner (2026-10-07). */
  canAssign?: boolean;
  hasMoney: boolean;
  tasks: Task[];
  appointments: LeadAppointment[];
  myEmail: string | null;
  /** Admins may move the current job's stage from here. */
  canEditStage?: boolean;
  /** The CRM tag pick list (2026-12-28). */
  tags: CrmTag[];
  onTagCreated: (tag: CrmTag) => void;
  /** The lead became this customer. */
  onConverted: (customerId: string) => void;
  onChanged: () => void;
  onTasksChanged: () => void;
  onAppointmentsChanged: () => void;
  /** Narrow layouts: the panel is a sheet with a close. */
  onClose?: () => void;
}) {
  const router = useRouter();
  const role = useRole();
  const isSales = role?.isSales === true;
  const [editing, setEditing] = useState(false);
  const [tempBusy, setTempBusy] = useState<LeadTemperature | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [booking, setBooking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState<LeadStatus | null>(null);
  const [repOpen, setRepOpen] = useState(false);
  const [addingTask, setAddingTask] = useState(false);
  const [showDoneTasks, setShowDoneTasks] = useState(false);
  const [addingAppt, setAddingAppt] = useState(false);
  const [showPastAppts, setShowPastAppts] = useState(false);
  const [showAllJobs, setShowAllJobs] = useState(false);
  // Commercial + panels (2026-10-12): typed in on the call; booking prices from them.
  const [panels, setPanels] = useState('');
  const [segmentBusy, setSegmentBusy] = useState(false);
  const [panelsBusy, setPanelsBusy] = useState(false);
  // Lead → customer (2026-12-29): the Type tag, Won and the Lead section's button all open it.
  const [converting, setConverting] = useState(false);
  const canConvert = record.kind === 'lead' && role?.isAdmin === true && !record.lead?.converted_job_id;
  const [openField, setOpenField] = useState<'status' | 'temp' | 'type' | 'panels' | null>(null);

  useEffect(() => {
    setEditing(false);
    setError(null);
    setBooking(false);
    setConfirmRemove(false);
    setNotice(null);
    setAddingTask(false);
    setShowDoneTasks(false);
    setAddingAppt(false);
    setShowPastAppts(false);
    setShowAllJobs(false);
    setOpenField(null);
    setConverting(false);
    setForm({
      name: record.name,
      phone: record.phone ?? '',
      email: record.email ?? '',
      address: record.address ?? '',
    });
  }, [record.key, record.name, record.phone, record.email, record.address]);

  useEffect(() => {
    setPanels(record.lead?.panel_count ? String(record.lead.panel_count) : '');
  }, [record.key, record.lead?.panel_count]);

  const setCommercial = async (on: boolean) => {
    if (!record.lead || (record.lead.is_commercial === true) === on) return;
    setSegmentBusy(true);
    const result = await setLeadCommercial(record.id, { isCommercial: on });
    setSegmentBusy(false);
    if (result.ok) onChanged();
    else setError(result.message);
  };

  const savePanelCount = async (text: string) => {
    if (!record.lead) return;
    const raw = text.trim();
    const next = raw ? Number(raw) : null;
    if (next !== null && !(Number.isInteger(next) && next > 0 && next <= 100000)) {
      setError('Panels is a whole number, e.g. 120.');
      return;
    }
    setOpenField(null);
    if (next === (record.lead.panel_count ?? null)) return;
    setPanelsBusy(true);
    const result = await setLeadCommercial(record.id, { panelCount: next });
    setPanelsBusy(false);
    if (result.ok) onChanged();
    else setError(result.message);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const result =
      record.kind === 'customer'
        ? await updateCustomer(record.id, {
            name: form.name.trim(),
            phone: form.phone.trim() || null,
            email: form.email.trim() || null,
            address: form.address.trim() || null,
            notes: record.customer?.notes ?? null,
          })
        : await updateLead(record.id, {
            name: form.name.trim(),
            phone: form.phone.trim() || null,
            email: form.email.trim() || null,
            address: form.address.trim() || null,
          });
    setSaving(false);
    if (result.ok) {
      setEditing(false);
      onChanged();
    } else {
      setError(result.message);
    }
  };

  const moveLead = async (status: LeadStatus) => {
    if (!record.lead || record.lead.status === status) return;
    // Visit booked / Visit done follow the service visit, never a tap.
    if (VISIT_DRIVEN_STATUSES.includes(status)) return;
    // Won means they are a customer: say which one.
    if (status === 'won' && canConvert) {
      setConverting(true);
      return;
    }
    setStatusBusy(status);
    const result = await setLeadStatus(record.id, status);
    setStatusBusy(null);
    if (result.ok) onChanged();
    else setError(result.message);
  };

  // Remove (2026-10-08): hides the lead everywhere; an admin can restore it.
  const removeLead = async () => {
    setRemoving(true);
    const result = await removeLeads([record.id]);
    setRemoving(false);
    setConfirmRemove(false);
    if (!result.ok) setError(result.message);
    else if (result.removed === 0) setError(removeSummary(result));
    else onChanged();
  };

  // Hot / Warm / Cold (2026-10-08); a dropdown since 2026-10-12 ("Not set" clears).
  const chooseTemperature = async (next: LeadTemperature | null) => {
    if (!record.lead || (record.lead.temperature ?? null) === next) return;
    setTempBusy(next ?? 'cold');
    const result = await setLeadTemperature(record.id, next);
    setTempBusy(null);
    if (result.ok) onChanged();
    else setError(result.message);
  };

  const assign = async (email: string | null) => {
    setRepOpen(false);
    const result = await assignLead(record.id, email);
    if (result.ok) onChanged();
    else setError(result.message);
  };

  const current = record.currentJob;
  const currentJob = current ? (jobs.find((j) => j.id === current.id) ?? null) : null;
  const otherJobs = jobs.filter((j) => j.id !== current?.id);
  const OTHER_JOBS_PREVIEW = 3;
  const nextDay = jobs
    .map((j) => j.scheduled_for)
    .filter((d): d is string => Boolean(d) && (d as string) >= todayISO())
    .sort()[0];
  const crew = current ? assignments.filter((a) => a.job_id === current.id) : [];
  const docs = finance.filter((f) => f.document_path);
  const summary = record.summary;
  const rep = record.lead?.assigned_to ?? null;
  const repName = rep ? (reps.find((r) => r.email.toLowerCase() === rep.toLowerCase())?.name ?? personName(rep) ?? rep) : null;
  const openTasks = tasks.filter((t) => !t.done_at);
  const doneTasks = tasks.filter((t) => t.done_at);
  // Local calendar day, not UTC: after ~7 PM in Kansas City the UTC date is
  // already tomorrow, which hid today's appointment and today's job (2026-09-11).
  const today = todayISO();
  const upcomingAppts = appointments.filter((a) => isUpcoming(a, today));
  const pastAppts = appointments.filter((a) => !isUpcoming(a, today)).reverse();

  // `automaticallyAdjustKeyboardInsets` is iOS-only (a no-op on the web): the
  // task and appointment forms sit low in this column, and since 2026-10-05
  // admins reach the workspace from the iPhone app, where the keyboard would
  // otherwise cover them.
  return (
    <ScrollView
      style={styles.column}
      // Sales: room at the end for the bottom-right keypad button.
      contentContainerStyle={[styles.content, isSales && { paddingBottom: 80 }]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets>
      {onClose ? (
        <Pressable onPress={onClose} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <Ionicons name="chevron-back" size={16} color={crmBrand.fg} />
          <Text style={styles.closeText}>Back to conversation</Text>
        </Pressable>
      ) : null}

      <RecordTags
        record={record}
        tags={tags}
        // Customers are the admins' to edit; a lead is its rep's too (RLS).
        canEdit={record.kind === 'lead' || role?.isAdmin === true}
        canCreate={canAssign}
        onChanged={onChanged}
        onTagCreated={onTagCreated}
        onMakeCustomer={canConvert ? () => setConverting(true) : undefined}
      />
      {record.kind === 'lead' ? (
        <ConvertLeadSheet
          visible={converting}
          lead={record}
          onClose={() => setConverting(false)}
          onDone={(r) => {
            setConverting(false);
            onConverted(r.customerId);
          }}
        />
      ) : null}

      {/* The call script (2026-10-12): one switch, filled in for this record. */}
      {record.kind === 'lead' || isSales ? <ScriptPanel record={record} /> : null}

      <PanelSection
        title="Contact"
        right={
          editing || (isSales && record.kind === 'customer') ? null : (
            <Pressable
              onPress={() => {
                openPanel('contact');
                setEditing(true);
              }}
              hitSlop={6}
              accessibilityLabel="Edit contact">
              <Ionicons name="create-outline" size={16} color={crmBrand.fg} />
            </Pressable>
          )
        }>
        {editing ? (
          <View style={styles.form}>
            {(['name', 'phone', 'email', 'address'] as const).map((field) => (
              <TextInput
                key={field}
                value={form[field]}
                onChangeText={(v) => setForm((f) => ({ ...f, [field]: v }))}
                placeholder={field.charAt(0).toUpperCase() + field.slice(1)}
                placeholderTextColor={colors.inkSoft}
                autoCapitalize={field === 'email' ? 'none' : 'sentences'}
                keyboardType={field === 'phone' ? 'phone-pad' : field === 'email' ? 'email-address' : 'default'}
                style={styles.input}
              />
            ))}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.formButtons}>
              <Pressable onPress={() => setEditing(false)} style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => void save()} disabled={saving} style={({ pressed }) => [styles.save, (pressed || saving) && styles.pressed]}>
                {saving ? <ActivityIndicator color={colors.textOnAction} size="small" /> : <Text style={styles.saveText}>Save</Text>}
              </Pressable>
            </View>
          </View>
        ) : (
          <>
            {record.referral ? (
              <Fact label="Referral network" value={record.customer?.business_name ?? 'Referral partner'} />
            ) : null}
            <Fact label="Phone" value={record.phoneE164 ? formatPhone(record.phoneE164) : record.phone} />
            <Fact label="Email" value={record.email} />
            <Fact label="Address" value={record.address} />
            {record.kind === 'customer' && !isSales && record.customer?.plan_tier ? (
              <Fact
                label="Plan"
                value={`${planSummary(record.customer.plan_tier, record.customer.plan_price_cents)}${
                  record.customer.contract_ends_on
                    ? ` · agreement to ${new Date(`${record.customer.contract_ends_on}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                    : ''
                }`}
              />
            ) : null}
            {record.kind === 'customer' && record.customer?.is_commercial ? (
              <Fact label="Commercial" value={record.customer.panel_count ? `${record.customer.panel_count} panels` : 'Panels not recorded'} />
            ) : null}
            {record.optedOut ? <Text style={styles.warn}>Replied STOP — texting is off. Calling is fine.</Text> : null}
            {record.duplicateOfName && !isSales ? (
              <Text style={styles.warn}>
                Possible duplicate of {record.duplicateOfName} (same phone or email) — merge it from the full customer record.
              </Text>
            ) : null}
            {record.serviceStatus === 'unpaid' && !isSales ? (
              <Text style={styles.warn}>Not a paying customer yet — booked by sales, card not charged.</Text>
            ) : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </>
        )}
      </PanelSection>

      {record.kind === 'customer' && !isSales ? (
        // The OTHER people on the record — a contractor's PM, office, site
        // lead (2026-09-12). The customer's own phone/email stay above; these
        // are additional. Loads its own rows; admin actions checked inside.
        <CustomerContacts
          customerId={record.id}
          customerName={record.name}
          isAdmin={role?.isAdmin === true}
          Section={PanelSection}
          onAction={() => openPanel('contacts')}
        />
      ) : null}

      {record.kind === 'lead' && record.lead ? (
        <PanelSection title="Lead">
          {/* Dropdowns (2026-10-12, Devon): Status, Temperature, Property, Panels. */}
          <View style={styles.fields}>
            <FieldSelect
              label="Status"
              value={record.lead.status}
              open={openField === 'status'}
              onToggle={() => setOpenField((o) => (o === 'status' ? null : 'status'))}
              busy={statusBusy !== null}
              options={(isSales ? SALES_STATUSES : ADMIN_STATUSES).map((st) => ({
                value: st,
                label: (isSales ? SALES_STATUS_LABEL[st] : undefined) ?? LEAD_STATUS_LABEL[st],
                disabled: VISIT_DRIVEN_STATUSES.includes(st),
                hint: VISIT_DRIVEN_STATUSES.includes(st) ? 'auto' : undefined,
              }))}
              onSelect={(v) => {
                setOpenField(null);
                void moveLead(v as LeadStatus);
              }}
            />
            <FieldSelect
              label="Temperature"
              value={record.lead.temperature ?? ''}
              open={openField === 'temp'}
              onToggle={() => setOpenField((o) => (o === 'temp' ? null : 'temp'))}
              busy={tempBusy !== null}
              options={[
                ...TEMPERATURES.map((t) => ({
                  value: t,
                  label: TEMPERATURE_META[t].label,
                  icon: TEMPERATURE_META[t].icon,
                  color: TEMPERATURE_META[t].color,
                })),
                { value: '', label: 'Not set' },
              ]}
              onSelect={(v) => {
                setOpenField(null);
                void chooseTemperature((v || null) as LeadTemperature | null);
              }}
            />
            <FieldSelect
              label="Property"
              value={record.lead.is_commercial ? 'business' : 'home'}
              open={openField === 'type'}
              onToggle={() => setOpenField((o) => (o === 'type' ? null : 'type'))}
              busy={segmentBusy}
              options={[
                { value: 'home', label: 'Home', icon: 'home' },
                { value: 'business', label: 'Business', icon: 'business', hint: 'commercial prices' },
              ]}
              onSelect={(v) => {
                setOpenField(null);
                void setCommercial(v === 'business');
              }}
            />
            <FieldSelect
              label="Panels"
              value={record.lead.panel_count ? String(record.lead.panel_count) : ''}
              display={record.lead.panel_count ? `${record.lead.panel_count} panels` : undefined}
              open={openField === 'panels'}
              onToggle={() => setOpenField((o) => (o === 'panels' ? null : 'panels'))}
              busy={panelsBusy}>
              <View style={styles.panelsExact}>
                <TextInput
                  value={panels}
                  onChangeText={setPanels}
                  onSubmitEditing={() => void savePanelCount(panels)}
                  placeholder="Exact count, e.g. 120"
                  placeholderTextColor={colors.inkSoft}
                  keyboardType="number-pad"
                  returnKeyType="done"
                  accessibilityLabel="Number of panels"
                  style={[styles.input, styles.flexOne]}
                />
                <Pressable onPress={() => void savePanelCount(panels)} style={({ pressed }) => [styles.save, pressed && styles.pressed]}>
                  <Text style={styles.saveText}>Set</Text>
                </Pressable>
              </View>
              <View style={styles.panelPicks}>
                {PANEL_PICKS.map((n) => (
                  <Pressable
                    key={n}
                    onPress={() => void savePanelCount(String(n))}
                    style={({ pressed }) => [
                      styles.panelPick,
                      record.lead?.panel_count === n && styles.panelPickOn,
                      pressed && styles.pressed,
                    ]}>
                    <Text style={[styles.panelPickText, record.lead?.panel_count === n && styles.panelPickTextOn]}>{n}</Text>
                  </Pressable>
                ))}
              </View>
              {record.lead.panel_count ? <FieldMenuRow label="Clear the count" onPress={() => void savePanelCount('')} /> : null}
            </FieldSelect>
          </View>
          {record.lead.is_commercial ? (
            <Text style={styles.factMuted}>{commercialHint(record.lead.panel_count ?? null)}</Text>
          ) : null}
          {record.lead.occupancy ? (
            // Owner-occupancy check (2026-10-13): owner of the building = the business there.
            <View style={styles.ownership}>
              <Ionicons
                name={record.lead.occupancy === 'verified' ? 'shield-checkmark' : 'help-circle'}
                size={15}
                color={record.lead.occupancy === 'verified' ? colors.olive : colors.amberDeep}
              />
              <View style={styles.flexOne}>
                <Text style={styles.ownershipTitle}>
                  {record.lead.occupancy === 'verified' ? 'Owner-occupied (verified)' : 'Ownership unverified — confirm on the call'}
                </Text>
                {record.lead.building_owner ? <Text style={styles.factMuted}>Building owner: {record.lead.building_owner}</Text> : null}
                {record.lead.occupancy_note ? <Text style={styles.factMuted}>{record.lead.occupancy_note}</Text> : null}
                {record.lead.website ? <Text style={styles.factMuted}>{record.lead.website}</Text> : null}
              </View>
            </View>
          ) : null}
          {isSales ? (
            <View style={styles.required}>
              {REQUIRED_FIELDS.map(([key, label]) => {
                const has = Boolean(record[key]?.trim());
                return (
                  <View key={key} style={styles.requiredItem}>
                    <Ionicons name={has ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={has ? colors.olive : colors.inkSoft} />
                    <Text style={[styles.requiredText, !has && styles.factMuted]}>{label}</Text>
                  </View>
                );
              })}
              <Text style={[styles.requiredVerdict, REQUIRED_FIELDS.every(([key]) => Boolean(record[key]?.trim())) && styles.requiredReady]}>
                {REQUIRED_FIELDS.every(([key]) => Boolean(record[key]?.trim())) ? 'Ready to book' : 'Needs all four to book a visit'}
              </Text>
            </View>
          ) : null}
          {record.lead.converted_job_id && VISIT_DRIVEN_STATUSES.includes(record.lead.status) ? (
            <VisitCard
              jobId={record.lead.converted_job_id}
              onChanged={onChanged}
              person={{ name: record.name, phone: record.phoneE164 ?? record.phone, email: record.email }}
            />
          ) : BOOKABLE.includes(record.lead.status) ? (
            booking ? (
              <BookVisitForm
                leadId={record.id}
                commercial={record.lead.is_commercial ? { panels: record.lead.panel_count ?? null } : null}
                onCancel={() => setBooking(false)}
                onBooked={(message) => {
                  setBooking(false);
                  setNotice(message);
                  onChanged();
                }}
              />
            ) : (
              <Pressable onPress={() => setBooking(true)} style={({ pressed }) => [styles.bookButton, pressed && styles.pressed]}>
                <Ionicons name="calendar-outline" size={15} color={colors.textOnAction} />
                <Text style={styles.bookButtonText}>Book visit</Text>
              </Pressable>
            )
          ) : null}
          {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          {isSales ? null : (
            <Fact label="Estimated value" value={record.lead.estimated_value != null ? money(record.lead.estimated_value) : null} />
          )}
          {isSales && !canAssign ? (
            <Fact label="Assigned to" value={repName ? firstName(repName) : 'You'} />
          ) : (
          <View style={styles.fact}>
            <Text style={styles.factLabel}>Owner</Text>
            {myEmail && rep?.toLowerCase() !== myEmail.toLowerCase() ? (
              <Pressable onPress={() => void assign(myEmail)} style={({ pressed }) => [styles.takeIt, pressed && styles.pressed]}>
                <Text style={styles.takeItText}>Take it</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => setRepOpen((v) => !v)} style={styles.repButton}>
              <Text style={[styles.factValue, !repName && styles.factMuted]}>{repName ? firstName(repName) : 'Nobody yet'}</Text>
              <Ionicons name={repOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.inkSoft} />
            </Pressable>
            {repOpen ? (
              <View style={styles.repList}>
                {reps.map((r) => (
                  <Pressable key={r.email} onPress={() => void assign(r.email)} style={({ pressed }) => [styles.repRow, pressed && styles.pressed]}>
                    <Text style={styles.repRowText}>{firstName(r.name)}</Text>
                    {rep?.toLowerCase() === r.email.toLowerCase() ? <Ionicons name="checkmark" size={14} color={colors.olive} /> : null}
                  </Pressable>
                ))}
                {rep ? (
                  <Pressable onPress={() => void assign(null)} style={({ pressed }) => [styles.repRow, pressed && styles.pressed]}>
                    <Text style={[styles.repRowText, styles.factMuted]}>Unassign</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
          )}
          {record.lead.lost_reason ? (
            <Fact label="Not interested because" value={record.lead.lost_reason} />
          ) : null}
          <IntakeAnswers record={record} canEdit={role?.isAdmin === true} />
          {role?.isAdmin ? <LeadConversion record={record} onConvert={canConvert ? () => setConverting(true) : undefined} /> : null}
          {(() => {
            // Who may remove (mirrors remove_leads()): admins, the manager;
            // a rep only a lead they added by hand.
            const mine =
              !!myEmail &&
              record.lead?.created_by?.toLowerCase() === myEmail.toLowerCase() &&
              !record.lead?.import_batch;
            const canRemove = role?.isAdmin || role?.isSalesManager || mine;
            if (!canRemove) return null;
            const booked = record.lead?.status === 'scheduled' || record.lead?.status === 'visit_done';
            if (booked) {
              return <Text style={styles.removeHint}>To remove this lead, cancel its visit first.</Text>;
            }
            return confirmRemove ? (
              <View style={styles.removeBox}>
                <Text style={styles.removeText}>
                  Remove {record.name}? It disappears from the CRM, the map and every count. An admin can restore it.
                </Text>
                <View style={styles.formButtons}>
                  <Pressable onPress={() => setConfirmRemove(false)} style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}>
                    <Text style={styles.cancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void removeLead()}
                    disabled={removing}
                    style={({ pressed }) => [styles.removeGo, (pressed || removing) && styles.pressed]}>
                    {removing ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.removeGoText}>Remove</Text>}
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable onPress={() => setConfirmRemove(true)} hitSlop={6} style={({ pressed }) => [styles.removeLink, pressed && styles.pressed]}>
                <Ionicons name="trash-outline" size={14} color={colors.danger} />
                <Text style={styles.removeLinkText}>Remove lead</Text>
              </Pressable>
            );
          })()}
        </PanelSection>
      ) : null}

      {isSales ? null : record.kind === 'customer' && currentJob ? (
        <CurrentJobCard
          job={currentJob}
          crew={crew.map((a) => a.name.split(' ')[0] ?? a.name)}
          nextDay={nextDay ?? null}
          canEdit={canEditStage}
          onChanged={onChanged}
        />
      ) : record.kind === 'customer' ? (
        <PanelSection
          title="Jobs"
          right={
            <Pressable
              onPress={() => router.push({ pathname: '/job-editor', params: { customerId: record.id } } as never)}
              hitSlop={6}
              accessibilityLabel="New job">
              <Ionicons name="add-circle-outline" size={18} color={crmBrand.fg} />
            </Pressable>
          }>
          <Text style={styles.factMuted}>No jobs yet.</Text>
        </PanelSection>
      ) : null}

      {!isSales && record.kind === 'customer' && hasMoney && summary ? (
        <PanelSection title="Money">
          <View style={styles.moneyRow}>
            <View style={styles.moneyCell}>
              <Text style={styles.moneyValue}>{money(summary.invoiced)}</Text>
              <Text style={styles.moneyLabel}>Invoiced</Text>
            </View>
            <View style={styles.moneyCell}>
              <Text style={styles.moneyValue}>{money(summary.paid)}</Text>
              <Text style={styles.moneyLabel}>Paid</Text>
            </View>
            <View style={styles.moneyCell}>
              <Text style={[styles.moneyValue, summary.balance > 0 && styles.moneyDue]}>{money(summary.balance)}</Text>
              <Text style={styles.moneyLabel}>Balance</Text>
            </View>
          </View>
        </PanelSection>
      ) : null}

      {record.kind === 'lead' ? (
        <PanelSection
          title={`Appointments${upcomingAppts.length ? ` · ${upcomingAppts.length}` : ''}`}
          right={
            <Pressable onPress={() => { openPanel('appointments'); setAddingAppt((v) => !v); }} hitSlop={6} accessibilityLabel={addingAppt ? 'Cancel new appointment' : 'New appointment'}>
              <Ionicons name={addingAppt ? 'close-circle-outline' : 'add-circle-outline'} size={18} color={crmBrand.fg} />
            </Pressable>
          }>
          {addingAppt ? (
            <AppointmentComposer
              leadId={record.id}
              reps={reps}
              myEmail={myEmail}
              defaultAssignee={record.lead?.assigned_to ?? null}
              onAdded={() => {
                setAddingAppt(false);
                onAppointmentsChanged();
              }}
              onCancel={() => setAddingAppt(false)}
            />
          ) : null}
          {upcomingAppts.length === 0 && !addingAppt ? (
            <Text style={styles.factMuted}>Nothing scheduled. Site visits and calls booked here show on the Calendar too.</Text>
          ) : null}
          {upcomingAppts.map((a) => (
            <AppointmentItem key={a.id} appointment={a} reps={reps} onChanged={onAppointmentsChanged} />
          ))}
          {pastAppts.length ? (
            <Pressable onPress={() => setShowPastAppts((v) => !v)} hitSlop={4}>
              <Text style={styles.linkText}>{showPastAppts ? 'Hide past' : `Show ${pastAppts.length} past`}</Text>
            </Pressable>
          ) : null}
          {showPastAppts ? pastAppts.slice(0, 10).map((a) => <AppointmentItem key={a.id} appointment={a} reps={reps} onChanged={onAppointmentsChanged} />) : null}
        </PanelSection>
      ) : null}

      <PanelSection
        title={`Tasks${openTasks.length ? ` · ${openTasks.length}` : ''}`}
        right={
          <Pressable onPress={() => { openPanel('tasks'); setAddingTask((v) => !v); }} hitSlop={6} accessibilityLabel={addingTask ? 'Cancel new task' : 'New task'}>
            <Ionicons name={addingTask ? 'close-circle-outline' : 'add-circle-outline'} size={18} color={crmBrand.fg} />
          </Pressable>
        }>
        {addingTask ? (
          <TaskComposer
            reps={reps}
            myEmail={myEmail}
            link={
              record.kind === 'customer'
                ? { customerId: record.id, jobId: current?.id ?? null }
                : { leadId: record.id }
            }
            onAdded={() => {
              setAddingTask(false);
              onTasksChanged();
            }}
            onCancel={() => setAddingTask(false)}
          />
        ) : null}
        {openTasks.length === 0 && !addingTask ? <Text style={styles.factMuted}>No open tasks.</Text> : null}
        {openTasks.map((t) => (
          <TaskItem key={t.id} task={t} reps={reps} onChanged={onTasksChanged} />
        ))}
        {doneTasks.length ? (
          <Pressable onPress={() => setShowDoneTasks((v) => !v)} hitSlop={4}>
            <Text style={styles.linkText}>{showDoneTasks ? 'Hide done' : `Show ${doneTasks.length} done`}</Text>
          </Pressable>
        ) : null}
        {showDoneTasks ? doneTasks.slice(0, 10).map((t) => <TaskItem key={t.id} task={t} reps={reps} onChanged={onTasksChanged} />) : null}
      </PanelSection>

      {!isSales && record.kind === 'customer' && currentJob ? (
        <PanelSection
          title={otherJobs.length ? `Other jobs · ${otherJobs.length}` : 'Jobs'}
          right={
            <Pressable
              onPress={() => router.push({ pathname: '/job-editor', params: { customerId: record.id } } as never)}
              hitSlop={6}
              accessibilityLabel="New job">
              <Ionicons name="add-circle-outline" size={18} color={crmBrand.fg} />
            </Pressable>
          }>
          {otherJobs.length === 0 ? <Text style={styles.factMuted}>Just the one.</Text> : null}
          {(showAllJobs ? otherJobs : otherJobs.slice(0, OTHER_JOBS_PREVIEW)).map((j) => (
            // The row opens the job; the pill on it is the same live stage
            // control as the current-job card (its own Pressable, so a tap
            // on the pill never navigates).
            <Pressable
              key={j.id}
              onPress={() => router.push({ pathname: '/job/[id]', params: { id: j.id } })}
              style={({ pressed }) => [styles.job, pressed && styles.pressed]}>
              <View style={styles.jobBody}>
                <Text style={styles.jobTitle} numberOfLines={1}>
                  {j.job_number ?? j.name}
                </Text>
                <Text style={styles.jobMeta} numberOfLines={1}>
                  {j.name !== j.job_number ? j.name : ''}
                  {j.completed_on
                    ? `${j.name !== j.job_number ? ' · ' : ''}done ${shortDate(j.completed_on)}`
                    : j.scheduled_for
                      ? `${j.name !== j.job_number ? ' · ' : ''}${shortDate(j.scheduled_for)}`
                      : ''}
                </Text>
              </View>
              <StagePillControl job={j} canEdit={canEditStage} onChanged={onChanged} compact />
            </Pressable>
          ))}
          {otherJobs.length > OTHER_JOBS_PREVIEW ? (
            <Pressable onPress={() => setShowAllJobs((v) => !v)} hitSlop={4}>
              <Text style={styles.linkText}>{showAllJobs ? 'Show fewer' : `Show all ${otherJobs.length}`}</Text>
            </Pressable>
          ) : null}
        </PanelSection>
      ) : null}

      {/* Solar proposals (2026-12-14): admins and sales; RLS picks the rows. */}
      {role?.isAdmin || isSales ? <RecordSolarProposals record={record} Section={PanelSection} /> : null}

      {record.kind === 'customer' && !isSales ? (
        <PanelSection
          title={`Files${docs.length + documents.length ? ` · ${docs.length + documents.length}` : ''}`}
          right={
            <Pressable
              onPress={() => router.push({ pathname: '/crm/[id]', params: { id: record.id, segment: 'documents' } })}
              hitSlop={6}
              accessibilityLabel="All documents">
              <Ionicons name="open-outline" size={15} color={crmBrand.fg} />
            </Pressable>
          }>
          {docs.length + documents.length === 0 ? (
            <Text style={styles.factMuted}>No documents yet.</Text>
          ) : (
            <>
              {docs.slice(0, 6).map((f) => (
                <View key={f.id} style={styles.file}>
                  <Ionicons name="document-text-outline" size={14} color={colors.inkSoft} />
                  <Text style={styles.fileText} numberOfLines={1}>
                    {f.document_number ?? f.type} · {money(f.amount)}
                  </Text>
                </View>
              ))}
              {documents.slice(0, 4).map((d) => (
                <View key={d.id} style={styles.file}>
                  <Ionicons name="shield-checkmark-outline" size={14} color={colors.inkSoft} />
                  <Text style={styles.fileText} numberOfLines={1}>
                    {d.file_name}
                  </Text>
                </View>
              ))}
            </>
          )}
        </PanelSection>
      ) : null}

      {/* Where it is (2026-10-09): a satellite picture with a pin; a tap opens
          the full Lead map zoomed in on it, every other pin still shown. */}
      {(() => {
        const src = record.kind === 'lead' ? record.lead : record.customer;
        const lat = (src as { lat?: number | null } | null)?.lat;
        const lng = (src as { lng?: number | null } | null)?.lng;
        if (lat == null || lng == null) return null;
        return (
          <PanelSection title="Map">
            {(() => {
              const hail = lastHailLabel(
                (src as { last_hail_at?: string | null } | null)?.last_hail_at,
                (src as { last_hail_size?: number | null } | null)?.last_hail_size,
                (src as { last_hail_miles?: number | null } | null)?.last_hail_miles,
              );
              return <Fact label="Last hail" value={hail ?? 'None in the last 2 years'} muted={!hail} />;
            })()}
            <RecordMiniMap
              lat={lat}
              lng={lng}
              approx={(src as { geocode_status?: string | null } | null)?.geocode_status === 'approx'}
              onOpen={() => router.push({ pathname: '/lead-map', params: { focus: record.key } } as never)}
            />
          </PanelSection>
        );
      })()}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  column: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: spacing.sm + 4, gap: spacing.sm, paddingBottom: spacing.xxl },
  close: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' },
  closeText: { color: crmBrand.fg, fontSize: 13, fontWeight: '700' },
  fact: { gap: 2 },
  factLabel: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  factValue: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  factMuted: { color: colors.inkSoft, fontWeight: '500', fontSize: 13 },
  warn: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  form: { gap: spacing.sm },
  input: {
    backgroundColor: colors.canvas,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm,
    color: colors.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  formButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  removeLink: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', marginTop: spacing.sm },
  removeLinkText: { color: colors.danger, fontSize: 13, fontWeight: '700' },
  removeHint: { color: colors.inkSoft, fontSize: 12, fontWeight: '600', marginTop: spacing.sm },
  removeBox: { gap: spacing.sm, backgroundColor: colors.dangerSoft, borderRadius: radii.sm, padding: spacing.sm, marginTop: spacing.sm },
  removeText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  removeGo: { backgroundColor: colors.danger, paddingHorizontal: spacing.lg, paddingVertical: 6, borderRadius: radii.pill, minWidth: 80, alignItems: 'center' },
  removeGoText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  cancel: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radii.pill },
  cancelText: { color: colors.inkSoft, fontSize: 13, fontWeight: '700' },
  save: { backgroundColor: colors.sun, paddingHorizontal: spacing.lg, paddingVertical: 6, borderRadius: radii.pill, minWidth: 70, alignItems: 'center' },
  saveText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  fields: { gap: spacing.sm },
  ownership: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start', backgroundColor: colors.canvas, borderRadius: radii.sm, padding: spacing.sm },
  ownershipTitle: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  flexOne: { flex: 1 },
  panelsExact: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, padding: spacing.sm },
  panelPicks: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingHorizontal: spacing.sm, paddingBottom: spacing.sm },
  panelPick: { paddingHorizontal: spacing.sm + 2, paddingVertical: 4, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.line },
  panelPickOn: { backgroundColor: colors.olive, borderColor: colors.olive },
  panelPickText: { color: colors.ink, fontSize: 12, fontWeight: '700' },
  panelPickTextOn: { color: colors.textInverse },
  required: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  requiredItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  requiredText: { color: colors.ink, fontSize: 12, fontWeight: '700' },
  requiredVerdict: { color: colors.inkSoft, fontSize: 12, fontWeight: '700', width: '100%' },
  requiredReady: { color: colors.olive },
  bookButton: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    backgroundColor: colors.sun,
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radii.pill,
  },
  bookButtonText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  notice: { color: colors.olive, fontSize: 12, fontWeight: '700' },
  repButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  repList: { marginTop: spacing.xs, backgroundColor: colors.canvas, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.line },
  repRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.sm + 2, paddingVertical: spacing.sm },
  repRowText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  job: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs },
  jobCurrent: {},
  jobBody: { flex: 1, gap: 1 },
  jobTitle: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  jobCurrentTag: { color: colors.olive, fontWeight: '800' },
  jobMeta: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  moneyRow: { flexDirection: 'row', gap: spacing.sm },
  moneyCell: { flex: 1, backgroundColor: colors.canvas, borderRadius: radii.sm, padding: spacing.sm, gap: 2 },
  moneyValue: { color: colors.ink, fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  moneyDue: { color: colors.danger },
  moneyLabel: { color: colors.inkSoft, fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 },
  file: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  fileText: { flex: 1, color: colors.ink, fontSize: 13, fontWeight: '600' },
  linkText: { color: crmBrand.fg, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
  takeIt: { alignSelf: 'flex-start', paddingHorizontal: spacing.sm, paddingVertical: 3, borderRadius: radii.pill, backgroundColor: colors.sun, marginBottom: 4 },
  takeItText: { color: colors.textOnAction, fontSize: 12, fontWeight: '800' },
});
