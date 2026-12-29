import Ionicons from '@expo/vector-icons/Ionicons';
import { type useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { ConvertLeadBox } from '@/components/crm/ConvertLeadSheet';
import { ADMIN_STATUSES, SALES_STATUSES, SALES_STATUS_LABEL } from '@/components/crm/workspace/DetailPanel';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import { type CustomerJob } from '@/lib/crm';
import { rememberCallPerson, scriptPersonOf } from '@/lib/callScript';
import { LEAD_STATUS_LABEL, type WorkspaceRecord } from '@/lib/crmWorkspace';
import { useKeypadLift } from '@/lib/dialerWindow';
import { createJob, updateJobStage } from '@/lib/jobs';
import { setLeadStatus, VISIT_DRIVEN_STATUSES, type LeadStatus } from '@/lib/sales';
import { isStage, STAGE_COLORS, stagesForJob, statusForStage, type Stage } from '@/lib/stages';
import { inAppCallingSupported } from '@/lib/voice';

/**
 * One-handed record actions for the phone layout of the CRM workspace
 * (2026-12-07, Devon: the CRM was "wonky and clunky" on his iPhone).
 *
 *   - `placeRecordCall` — the call routing WorkspaceCenter always used (the
 *     in-app call screen = the company line / the rep's Twilio number; never
 *     the phone's own dialer for a rep), shared with the list's swipe actions.
 *   - `RecordActionBar` — Call · Text · Note · Book · Stage · Estimate along
 *     the bottom of an open record, every button ≥ 44 pt.
 *   - `StageSheet` — the lead funnel status or the current job's stage as a
 *     sheet of 44 pt rows (same writes as DetailPanel: `setLeadStatus`,
 *     `updateJobStage`).
 *   - `prepareEstimateJob` — the job an estimate hangs off: the customer's
 *     current job, a won lead's job, or (after a confirm) a fresh project. A
 *     lead goes through `ConvertLeadSheet` first.
 */

/** Hit target floor for everything here (Apple HIG). */
export const TOUCH = 44;

/**
 * Start a call to the record. Returns a notice to show instead when the call
 * cannot be placed from here, else null.
 */
export function placeRecordCall(
  record: WorkspaceRecord,
  { isSales, router }: { isSales: boolean; router: ReturnType<typeof useRouter> },
): string | null {
  const phone = record.phoneE164;
  if (!phone) return 'No phone number on file.';
  const params: Record<string, string> = { to: phone, name: record.name };
  if (record.kind === 'customer') params.customerId = record.id;
  if (!inAppCallingSupported() && isSales) {
    // Never the phone's own dialer for a rep: that would show the customer
    // their PERSONAL number.
    return 'Calls from your DC Solar number work in the DC Solar app or at app.dcsolarkc.com.';
  }
  // The call screen's Script button fills in this record (2026-10-12).
  rememberCallPerson(phone, scriptPersonOf(record));
  router.push({ pathname: inAppCallingSupported() ? '/call' : '/messages/thread', params } as never);
  return null;
}

/** True while the software keyboard is up (iOS: from the moment it starts to show). */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const show = Keyboard.addListener(showEvent, (e) => setHeight(e.endCoordinates.height));
    const hide = Keyboard.addListener(hideEvent, () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

export interface RecordAction {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  primary?: boolean;
}

/**
 * The sticky bar. Sits directly above the tab bar (which already carries the
 * home-indicator inset), so it adds no inset of its own inside the tabs;
 * `bottomInset` covers a screen with no tab bar under it. Hidden while the
 * keyboard is up so the composer gets the room.
 */
export function RecordActionBar({ actions, bottomInset = 0 }: { actions: RecordAction[]; bottomInset?: number }) {
  const keyboard = useKeyboardHeight();
  // Sales: the keypad button sits bottom-right; lift it over the bar.
  useKeypadLift(keyboard > 0 ? 0 : BAR_HEIGHT);
  if (keyboard > 0) return null;
  return (
    <View style={[styles.bar, { paddingBottom: bottomInset }]} accessibilityRole="toolbar">
      {actions.map((a) => (
        <Pressable
          key={a.key}
          onPress={a.onPress}
          disabled={a.disabled || a.busy}
          accessibilityRole="button"
          accessibilityLabel={a.label}
          accessibilityState={{ disabled: a.disabled || a.busy }}
          style={({ pressed }) => [styles.barButton, pressed && styles.pressed]}>
          <View style={[styles.barIcon, a.primary && styles.barIconPrimary, a.disabled && styles.barIconMuted]}>
            {a.busy ? (
              <ActivityIndicator size="small" color={a.primary ? colors.textOnAction : crmBrand.fg} />
            ) : (
              <Ionicons
                name={a.icon}
                size={19}
                color={a.disabled ? colors.inkSoft : a.primary ? colors.textOnAction : crmBrand.fg}
              />
            )}
          </View>
          <Text style={[styles.barLabel, a.disabled && styles.barLabelMuted]} numberOfLines={1}>
            {a.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
const BAR_HEIGHT = 60;

/** A 44 pt+ row in a sheet. */
export function SheetRow({
  label,
  onPress,
  selected = false,
  disabled = false,
  busy = false,
  hint,
  dot,
}: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  dot?: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      style={({ pressed }) => [styles.sheetRow, selected && styles.sheetRowOn, pressed && styles.pressed]}>
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <Text style={[styles.sheetRowText, disabled && styles.muted]} numberOfLines={1}>
        {label}
      </Text>
      {hint ? <Text style={styles.sheetHint}>{hint}</Text> : null}
      {busy ? (
        <ActivityIndicator size="small" color={crmBrand.fg} />
      ) : selected ? (
        <Ionicons name="checkmark" size={18} color={colors.olive} />
      ) : null}
    </Pressable>
  );
}

/** What the stage chip under the name says, and whether it opens a sheet. */
export function stageChipOf(
  record: WorkspaceRecord,
  job: CustomerJob | null,
  { isSales, canEditStage }: { isSales: boolean; canEditStage: boolean },
): { label: string; bg: string; fg: string; editable: boolean } | null {
  if (record.kind === 'lead' && record.lead) {
    const st = record.lead.status;
    return {
      label: (isSales ? SALES_STATUS_LABEL[st] : undefined) ?? LEAD_STATUS_LABEL[st] ?? st,
      bg: crmBrand.bg,
      fg: crmBrand.deep,
      // Always opens: the sheet shows the visit-driven statuses as "auto".
      editable: true,
    };
  }
  if (isSales) return null;
  const lite = record.currentJob;
  if (!lite) return null;
  const stage = isStage(lite.stage) ? lite.stage : null;
  const c = stage ? STAGE_COLORS[stage] : { bg: colors.surfaceSunk, fg: colors.inkSoft };
  return {
    label: stage ?? lite.status ?? 'No stage',
    bg: c.bg,
    fg: c.fg,
    editable: canEditStage && job !== null && !job.is_internal,
  };
}

/** The sheet body: lead statuses, or the current job's stages. */
export function StageOptions({
  record,
  job,
  isSales,
  onDone,
  onConverted,
}: {
  record: WorkspaceRecord;
  job: CustomerJob | null;
  isSales: boolean;
  onDone: () => void;
  /** Admins: Won asks which customer, in this same sheet, then reports back. */
  onConverted?: (customerId: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);

  if (record.kind === 'lead' && record.lead) {
    const current = record.lead.status;
    if (converting && onConverted) {
      return (
        <View style={styles.sheetList}>
          <Text style={styles.convertTitle}>Won: make {record.name} a customer</Text>
          <ConvertLeadBox lead={record} onDone={(r) => onConverted(r.customerId)} />
        </View>
      );
    }
    return (
      <View style={styles.sheetList}>
        {(isSales ? SALES_STATUSES : ADMIN_STATUSES).map((st) => {
          const auto = VISIT_DRIVEN_STATUSES.includes(st);
          return (
            <SheetRow
              key={st}
              label={(isSales ? SALES_STATUS_LABEL[st] : undefined) ?? LEAD_STATUS_LABEL[st]}
              selected={st === current}
              disabled={auto}
              hint={auto ? 'follows the visit' : undefined}
              busy={busy === st}
              onPress={async () => {
                if (st === current) return onDone();
                if (st === 'won' && onConverted && !record.lead?.converted_job_id) return setConverting(true);
                setBusy(st);
                setError(null);
                const result = await setLeadStatus(record.id, st as LeadStatus);
                setBusy(null);
                if (result.ok) onDone();
                else setError(result.message);
              }}
            />
          );
        })}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    );
  }
  if (!job) return <Text style={styles.muted}>This customer has no project yet.</Text>;
  const current = isStage(job.stage) ? job.stage : null;
  return (
    <View style={styles.sheetList}>
      {stagesForJob(job).map((s: Stage) => (
        <SheetRow
          key={s}
          label={s}
          dot={STAGE_COLORS[s].fg}
          selected={s === current}
          busy={busy === s}
          onPress={async () => {
            if (s === current) return onDone();
            setBusy(s);
            setError(null);
            const result = await updateJobStage(job.id, s);
            setBusy(null);
            if (result.ok) onDone();
            else setError(result.message);
          }}
        />
      ))}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

/**
 * What "Estimate" has to do first. `direct` = a job already exists (open the
 * builder now); `convert` = a lead that becomes a customer first (`ConvertLeadSheet`);
 * `newJob` = a customer with no project yet.
 */
export function estimatePlan(record: WorkspaceRecord): { kind: 'direct'; jobId: string } | { kind: 'convert' } | { kind: 'newJob' } {
  if (record.kind === 'lead') {
    const jobId = record.lead?.converted_job_id ?? null;
    return jobId ? { kind: 'direct', jobId } : { kind: 'convert' };
  }
  return record.currentJob ? { kind: 'direct', jobId: record.currentJob.id } : { kind: 'newJob' };
}

/** Open the new project if one is needed. The caller has already confirmed. */
export async function prepareEstimateJob(
  record: WorkspaceRecord,
): Promise<{ ok: true; jobId: string; customerId: string | null } | { ok: false; message: string }> {
  const plan = estimatePlan(record);
  if (plan.kind === 'direct') return { ok: true, jobId: plan.jobId, customerId: record.kind === 'customer' ? record.id : null };
  if (plan.kind === 'convert') return { ok: false, message: 'Make this lead a customer first.' };
  const job = await createJob({
    name: record.name,
    description: null,
    status: statusForStage('Pending Estimate'),
    stage: 'Pending Estimate',
    address: record.address,
    customer_id: record.id,
    project_manager: null,
    project_manager_phone: null,
    completed_on: null,
    module_count: null,
    module_watts: null,
    job_type: null,
    critter_guard_panels: null,
    has_critter_guard: false,
  });
  if (!job.ok) return { ok: false, message: job.message };
  return { ok: true, jobId: job.id, customerId: record.id };
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingHorizontal: spacing.xs,
  },
  barButton: {
    flex: 1,
    minHeight: BAR_HEIGHT,
    minWidth: TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 6,
  },
  barIcon: {
    width: 36,
    height: 30,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: crmBrand.bg,
  },
  barIconPrimary: { backgroundColor: colors.sun },
  barIconMuted: { backgroundColor: colors.surfaceSunk },
  barLabel: { color: colors.ink, fontSize: 11, fontWeight: '700' },
  barLabelMuted: { color: colors.inkSoft },
  sheetList: { gap: 2 },
  convertTitle: { color: colors.ink, fontSize: 15, fontWeight: '800', marginBottom: spacing.sm },
  sheetRow: {
    minHeight: TOUCH + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
  },
  sheetRowOn: { backgroundColor: colors.surfaceSunk },
  sheetRowText: { flex: 1, color: colors.ink, fontSize: 16, fontWeight: '600' },
  sheetHint: { color: colors.inkSoft, fontSize: 12, fontWeight: '600' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  muted: { color: colors.inkSoft },
  error: { color: colors.danger, fontSize: 13, fontWeight: '700', paddingHorizontal: spacing.md, paddingTop: spacing.xs },
  pressed: { opacity: 0.6 },
});
