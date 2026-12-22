import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';

import { HourEntryEditor, type EditableHourEntry } from '@/components/HourEntryEditor';
import { LogHoursSheet } from '@/components/LogHoursSheet';
import {
  AnimatedPressable,
  AppText,
  Button,
  Card,
  Chip,
  EmptyState,
  FadeInUp,
  Pill,
  Screen,
  SkeletonList,
  StatTile,
} from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import {
  accruedPayroll,
  fetchHoursData,
  forecastPayroll,
  fetchPayrollRuns,
  formatPayrollDate,
  listPayrollPeriods,
  payrollState,
  recordPayrollRun,
  runsForPeriod,
  summarizePeriod,
  type HoursData,
  type OpenShift,
  type PayrollRun,
  type RawHourEntry,
  type PayrollState,
} from '@/lib/payroll';
import { zonedDate, zonedTime } from '@/lib/hoursAdmin';
import { fetchJobOptions, type JobOption } from '@/lib/myhours';
import { useRole } from '@/lib/role';

function formatHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} h`;
}

function formatMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Headline under the period dates, driven by where we are in the cycle. */
function stateLabel(state: PayrollState, pre: boolean): string {
  if (pre) return 'Paid before tracking';
  switch (state) {
    case 'current':
      return 'Current payroll — still accruing';
    case 'awaiting-submit':
      return 'Closed — not submitted yet';
    case 'submitted':
      return 'Submitted — awaiting payday';
    case 'paid':
      return 'Paid';
  }
}

/** Human Resources hub accent — the Hours tab lives under HR on Home. */
const hr = hubColors.hr;

/**
 * Where the period sits in the cycle, in color. Unchanged meanings — this
 * map now feeds `<Pill>` instead of a local `styles.stateChip`. "Current"
 * wears the HR green (was ocean); the other three keep their stage colours.
 */
function stateChipStyle(state: PayrollState) {
  switch (state) {
    case 'current':
      return { bg: hr.bg, fg: hr.deep };
    case 'awaiting-submit':
      return { bg: colors.amberSoft, fg: colors.amberDeep };
    case 'submitted':
      return { bg: colors.indigoSoft, fg: colors.indigoDeep };
    case 'paid':
      return { bg: colors.mintSoft, fg: colors.mintDeep };
  }
}

/** Prev/Next period pager in the HR green (the kit `Chip` has no HR tone). */
function PagerChip({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: 'chevron-back' | 'chevron-forward';
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <AnimatedPressable
      onPress={onPress}
      disabled={disabled}
      haptic="tapLight"
      scaleTo={0.94}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.pagerChip,
        { backgroundColor: pressed ? hr.fg : hr.bg },
        disabled && styles.pagerChipDisabled,
      ]}>
      {({ pressed }: { pressed: boolean }) => {
        const fg = pressed ? colors.textInverse : hr.deep;
        return (
          <>
            {icon === 'chevron-back' ? <Ionicons name={icon} size={14} color={fg} /> : null}
            <AppText variant="caption" color={fg}>
              {label}
            </AppText>
            {icon === 'chevron-forward' ? <Ionicons name={icon} size={14} color={fg} /> : null}
          </>
        );
      }}
    </AnimatedPressable>
  );
}

/**
 * The employee tiles' number size, from the text's length (2026-11-08).
 * These used iOS `adjustsFontSizeToFit` with no floor: a card measured mid
 * fade-in (the third one down, reliably) shrank its numbers to a few points
 * and never re-measured. A fixed size per length is the same on every card.
 */
function tileFit(text: string): { fontSize: number; lineHeight: number } {
  const n = text.length;
  const fontSize = n <= 8 ? 20 : n <= 9 ? 18 : n <= 10 ? 17 : n <= 11 ? 15 : 14;
  return { fontSize, lineHeight: Math.round(fontSize * 1.25) };
}

export default function HoursScreen() {
  const role = useRole();
  // Employees (2026-10-13): everyone signed in sees the screen. Admins get the
  // whole crew, pay and payroll runs; anyone else gets their OWN hours (RLS
  // returns only their rows) by pay period — no pay figures, no logging.
  const isAdmin = role?.isAdmin === true;
  const [data, setData] = useState<HoursData | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Recorded Gusto runs, one per receipt (see payroll_runs); runsForPeriod
  // splits them into the period's regular run + its off-cycle corrections.
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [runFormOpen, setRunFormOpen] = useState(false);
  // The run being corrected (null = recording a new one) and its kind.
  const [editingRun, setEditingRun] = useState<PayrollRun | null>(null);
  const [runKind, setRunKind] = useState<PayrollRun['kind']>('regular');
  const [runPayday, setRunPayday] = useState('');
  const [runGross, setRunGross] = useState('');
  const [runWithdrawn, setRunWithdrawn] = useState('');
  const [runReceiptId, setRunReceiptId] = useState('');
  const [runSaving, setRunSaving] = useState(false);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [openNames, setOpenNames] = useState<Set<string>>(new Set());
  // The multi-employee "Log hours" sheet (LogHoursSheet) — one save writes a
  // row per ticked person.
  const [logOpen, setLogOpen] = useState(false);
  const [logMessage, setLogMessage] = useState<string | null>(null);
  // Admin editing (2026-11-07): one entry open at a time, keyed `source:id`.
  const [editingKey, setEditingKey] = useState<string | null>(null);
  // "Add hours for <person>": the person's card key while its sheet is open.
  const [addForKey, setAddForKey] = useState<string | null>(null);
  const [cardMessage, setCardMessage] = useState<{ key: string; text: string } | null>(null);
  const [jobOptions, setJobOptions] = useState<JobOption[]>([]);

  const periods = useMemo(() => listPayrollPeriods(), []);
  // Default to the current (last) period.
  const [periodIndex, setPeriodIndex] = useState(periods.length - 1);
  const period = periods[periodIndex];
  const state = payrollState(period);
  const isPaid = state === 'paid';

  const load = useCallback(async () => {
    if (role?.isAdmin) {
      const [hoursData, runList, jobList] = await Promise.all([
        fetchHoursData(),
        fetchPayrollRuns(),
        fetchJobOptions(),
      ]);
      setData(hoursData);
      setRuns(runList);
      setJobOptions(jobList);
    } else if (role) {
      // Own rows only. Clock-in shifts carry the email and logged hours the
      // name, so fold them into one card.
      const own = await fetchHoursData();
      const me = role.displayName || 'My hours';
      setData(
        own
          ? {
              ...own,
              entries: own.entries.map((e) => ({ ...e, name: me, personKey: 'me' })),
              openShifts: own.openShifts.map((o) => ({ ...o, name: me, personKey: 'me' })),
            }
          : null,
      );
      setRuns([]);
    } else {
      setData(null);
    }
    setLoaded(true);
  }, [role]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const overview = useMemo(
    () => (data ? summarizePeriod(data, period) : null),
    [data, period],
  );

  // Company payroll taxes (2026-10-14): forecast for this period, and everything accrued
  // (worked, not yet paid) across periods. A recorded run shows the ACTUAL taxes instead.
  // 2026-12-22: the forecast counts salaried owners at their fixed 80 h and each hourly
  // person's pace for the days left, so "Payroll due" is the whole period, not hours so far.
  const forecast = useMemo(() => (data ? forecastPayroll(data, period, periods) : null), [data, period, periods]);
  const taxEstimate = forecast?.projected ?? null;
  const accrued = useMemo(() => (data ? accruedPayroll(data, runs, periods) : null), [data, runs, periods]);

  // Every run for this period (regular + off-cycle) and what they cost the company.
  const periodRuns = useMemo(() => {
    const { regular, offCycle } = runsForPeriod(runs, period);
    return [...(regular ? [regular] : []), ...offCycle];
  }, [runs, period]);
  const periodCost = useMemo(() => {
    const gross = periodRuns.reduce((s, r) => s + r.gross_wages, 0);
    const total = periodRuns.reduce((s, r) => s + r.total_withdrawn, 0);
    return { gross, total, taxes: Math.max(0, total - gross) };
  }, [periodRuns]);

  const { regular: recordedRun, offCycle: offCycleRuns } = useMemo(
    () => runsForPeriod(runs, period),
    [runs, period],
  );

  /**
   * Open the form to correct `run`, or to record a new run of `kind`. A new
   * regular run is prefilled from what the screen already knows: Gusto pays
   * on the period's payday, and gross is the period's hours × rates. An
   * off-cycle run pays one person, so its gross starts blank. Withdrawn
   * comes off the pay receipt / Chase and has no in-app source.
   */
  const openRunForm = (run: PayrollRun | null, kind: PayrollRun['kind']) => {
    setEditingRun(run);
    setRunKind(run?.kind ?? kind);
    setRunPayday(run?.payday ?? period.payOn ?? '');
    setRunGross(
      run
        ? String(run.gross_wages)
        : kind === 'regular'
          ? (forecast?.projected.gross ?? overview?.totalPeriodPay ?? 0).toFixed(2)
          : '',
    );
    setRunWithdrawn(run ? String(run.total_withdrawn) : '');
    setRunReceiptId(run?.receipt_id ?? '');
    setRunMessage(null);
    setRunFormOpen(true);
  };

  const saveRun = async () => {
    const gross = Number(runGross);
    const withdrawn = Number(runWithdrawn);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(runPayday.trim())) {
      setRunMessage('Payday must be YYYY-MM-DD.');
      return;
    }
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(withdrawn) || withdrawn <= 0) {
      setRunMessage('Enter the gross wages and the total withdrawn from the bank.');
      return;
    }
    setRunSaving(true);
    setRunMessage(null);
    const result = await recordPayrollRun({
      // Editing keeps the run's own dates: the 08/18–08/28 transition run
      // sits inside the app's Aug 18–31 period and must not be stretched.
      id: editingRun?.id,
      periodStart: editingRun?.period_start ?? period.start,
      periodEnd: editingRun?.period_end ?? period.end,
      payday: runPayday.trim(),
      grossWages: gross,
      totalWithdrawn: withdrawn,
      receiptId: runReceiptId.trim() || null,
      kind: runKind,
    });
    setRunSaving(false);
    if (result.ok) {
      setRunFormOpen(false);
      await load();
    } else {
      setRunMessage(result.message);
    }
  };

  const toggle = (name: string) => {
    setOpenNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const placeholder = (message: string) => (
    <Card>
      <EmptyState icon="time" title={message} />
    </Card>
  );

  const chipStyle = stateChipStyle(state);

  const jobLabel = (jobId: string | null) =>
    jobId ? (data?.jobLabels.get(jobId) ?? 'Job') : 'No job';

  const entryEditable = (entry: RawHourEntry): EditableHourEntry =>
    entry.source === 'clock'
      ? {
          kind: 'clock',
          id: entry.id,
          clockIn: entry.clockIn as string,
          clockOut: entry.clockOut ?? null,
          jobId: entry.jobId,
          note: entry.note,
        }
      : { kind: 'logged', id: entry.id, hours: entry.hours, date: entry.date, jobId: entry.jobId, note: entry.note };

  const openShiftEditable = (shift: OpenShift): EditableHourEntry => ({
    kind: 'clock',
    id: shift.id,
    clockIn: shift.clockIn,
    clockOut: null,
    jobId: shift.jobId,
    note: shift.note,
  });

  /** One tappable entry row; tapping opens the inline editor in its place. */
  const renderEntry = (
    personKey: string,
    entry: EditableHourEntry,
    view: { title: string; job: string; hours: string; note: string | null; warn: boolean },
  ) => {
    const key = `${entry.kind}:${entry.id}`;
    if (editingKey === key) {
      return (
        <HourEntryEditor
          key={key}
          entry={entry}
          jobs={jobOptions}
          editorEmail={role?.email ?? null}
          onCancel={() => setEditingKey(null)}
          onDone={(what) => {
            setEditingKey(null);
            setCardMessage({ key: personKey, text: what === 'deleted' ? 'Entry deleted.' : 'Entry saved.' });
            void load();
          }}
        />
      );
    }
    return (
      <AnimatedPressable
        key={key}
        onPress={() => {
          setAddForKey(null);
          setCardMessage(null);
          setEditingKey(key);
        }}
        haptic="tapLight"
        scaleTo={0.99}
        accessibilityRole="button"
        accessibilityLabel={`Edit ${view.title}, ${view.hours}`}
        style={({ pressed }) => [styles.entryRow, pressed && { opacity: 0.6 }]}>
        <Ionicons
          name={entry.kind === 'clock' ? 'time-outline' : 'create-outline'}
          size={14}
          color={view.warn ? colors.danger : colors.textMuted}
        />
        <View style={styles.entryBody}>
          <AppText variant="caption" color={colors.textPrimary} numberOfLines={1}>
            {view.title} · {view.job}
          </AppText>
          {view.note ? (
            <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
              {view.note}
            </AppText>
          ) : null}
        </View>
        <AppText variant="bodyStrong" color={view.warn ? colors.danger : colors.textPrimary} style={styles.jobNumber}>
          {view.hours}
        </AppText>
        <Ionicons name="chevron-forward" size={12} color={colors.textMuted} />
      </AnimatedPressable>
    );
  };

  const openJob = (jobId: string) => {
    router.push({ pathname: '/job/[id]', params: { id: jobId, focus: 'hours' } });
  };

  return (
    <>
      {/* Root-stack header, same convention as every more/* screen: the
          title is declared in the body, the back arrow comes from
          app/_layout.tsx. */}
      <Stack.Screen options={{ title: 'Hours' }} />
      <Screen edges={[]} refreshing={refreshing} onRefresh={onRefresh}>
        {!loaded ? (
          <SkeletonList count={4} height={110} />
        ) : !role ? (
          placeholder('Sign in to see crew hours.')
        ) : !overview ? (
          placeholder('Hours are not available right now.')
        ) : (
          <>
            <Card tone="sunk" style={styles.periodCard}>
              <View style={styles.periodPagerRow}>
                <PagerChip
                  label="Prev"
                  icon="chevron-back"
                  disabled={periodIndex === 0}
                  onPress={() => setPeriodIndex((i) => Math.max(0, i - 1))}
                />
                <View style={styles.periodLabelWrap}>
                  <AppText variant="heading" align="center">
                    {period.label}
                  </AppText>
                  <Pill
                    label={stateLabel(state, period.pre)}
                    bg={chipStyle.bg}
                    fg={chipStyle.fg}
                    style={styles.stateChip}
                  />
                </View>
                <PagerChip
                  label="Next"
                  icon="chevron-forward"
                  disabled={periodIndex === periods.length - 1}
                  onPress={() => setPeriodIndex((i) => Math.min(periods.length - 1, i + 1))}
                />
              </View>

              <View style={styles.tileRow}>
                <StatTile
                  label={isAdmin ? 'Crew hours' : 'Your hours'}
                  value={overview.totalPeriodHours}
                  suffix=" h"
                  decimals={1}
                  tone="olive"
                  countUp
                />
                {isAdmin ? (
                  <StatTile
                    label={periodRuns.length > 0 ? 'Payroll paid' : forecast && !forecast.finished ? 'Payroll due (projected)' : 'Payroll due'}
                    value={periodRuns.length > 0 ? periodCost.gross : (forecast?.projected.gross ?? overview.totalPeriodPay)}
                    prefix="$"
                    decimals={2}
                    tone={5}
                    countUp
                  />
                ) : (
                  <StatTile
                    label={`${period.end.slice(0, 4)} so far`}
                    value={overview.employees[0]?.ytdHours ?? 0}
                    suffix=" h"
                    decimals={1}
                    tone={5}
                    countUp
                  />
                )}
              </View>

              {isAdmin && !period.pre && taxEstimate && (taxEstimate.gross > 0 || periodRuns.length > 0) ? (
                <View style={styles.taxBox}>
                  {periodRuns.length > 0 ? (
                    <>
                      {/* Total company cost = every Gusto run for this period, as it left Chase
                          (wages + all payroll taxes). Reimbursements in the same withdrawal are shown
                          but are not labor. 2026-10-14. */}
                      <View style={styles.taxRow}>
                        <AppText variant="bodyStrong">Total company cost</AppText>
                        <AppText variant="bodyStrong">{formatMoney(periodCost.total)}</AppText>
                      </View>
                      <AppText variant="caption" color={colors.textMuted}>
                        {`Gross wages ${formatMoney(periodCost.gross)} + company payroll taxes ${formatMoney(periodCost.taxes)}${
                          taxEstimate.gross > 0 ? ` (forecast was ${formatMoney(taxEstimate.employerTaxes)})` : ''
                        }`}
                      </AppText>
                      {periodRuns.map((run) => (
                        <AppText key={run.id} variant="caption" color={colors.textSecondary}>
                          {`${run.kind === 'off_cycle' ? 'Off-cycle run' : 'Gusto run'}: Chase withdrawal ${formatMoney(run.total_withdrawn + run.reimbursements)} ${
                            run.bank_withdrawn_on
                              ? `on ${formatPayrollDate(run.bank_withdrawn_on)}`
                              : `pending — payday ${formatPayrollDate(run.payday)}`
                          }${run.reimbursements ? ` (includes ${formatMoney(run.reimbursements)} reimbursement, not wages)` : ''}`}
                        </AppText>
                      ))}
                    </>
                  ) : (
                    <>
                      {/* 2026-12-22 forecast: salaried owners at 80 h, hourly crew logged + pace. */}
                      <View style={styles.taxRow}>
                        <AppText variant="bodyStrong">
                          {forecast && !forecast.finished ? 'Projected payroll cost' : 'Total payroll cost (est.)'}
                        </AppText>
                        <AppText variant="bodyStrong">{formatMoney(taxEstimate.totalCost)}</AppText>
                      </View>
                      <AppText variant="caption" color={colors.textMuted}>
                        {`Wages ${formatMoney(taxEstimate.gross)} + company payroll taxes ${formatMoney(taxEstimate.employerTaxes)} — about what Gusto withdraws${
                          period.payOn ? ` for the ${formatPayrollDate(period.payOn)} payday` : ''
                        }`}
                      </AppText>
                      {forecast && !forecast.finished ? (
                        <>
                          <View style={styles.taxRow}>
                            <AppText variant="body">{`Accrued so far (through ${formatPayrollDate(forecast.asOf)})`}</AppText>
                            <AppText variant="bodyStrong">{formatMoney(forecast.accrued.totalCost)}</AppText>
                          </View>
                          <AppText variant="caption" color={colors.textMuted}>
                            {`Wages earned ${formatMoney(forecast.accrued.gross)} + taxes ${formatMoney(forecast.accrued.employerTaxes)} · ${forecast.workDaysLeft} crew work day${forecast.workDaysLeft === 1 ? '' : 's'} left`}
                          </AppText>
                        </>
                      ) : null}
                      {forecast?.people.map((p) => (
                        <View key={p.key} style={styles.taxRow}>
                          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1 }} numberOfLines={2}>
                            {p.salaried
                              ? `${p.name} · salary ${formatHours(p.projectedHours)}`
                              : forecast.finished || p.projectedHours - p.loggedHours < 0.05
                                ? `${p.name} · ${formatHours(p.loggedHours)} logged`
                                : `${p.name} · ${formatHours(p.loggedHours)} logged + ~${formatHours(p.projectedHours - p.loggedHours)} at their pace`}
                          </AppText>
                          <AppText variant="caption" color={colors.textPrimary}>
                            {formatMoney(p.projectedGross)}
                          </AppText>
                        </View>
                      ))}
                      <AppText variant="caption" color={colors.textMuted}>
                        {`Company taxes: Social Security + Medicare ${formatMoney(taxEstimate.ssMedicare)} · federal unemployment ${formatMoney(taxEstimate.futa)} · Missouri unemployment ${formatMoney(taxEstimate.moUi)}. Salaried people count their full 80 h; hourly pace = each person's hours per work day over the last three periods (Mon–Sat, holidays off).`}
                      </AppText>
                    </>
                  )}
                </View>
              ) : null}

              {isAdmin && accrued && accrued.periods.length > 0 ? (
                <View style={styles.taxBox}>
                  <View style={styles.taxRow}>
                    <AppText variant="bodyStrong">Accrued, not yet paid</AppText>
                    <AppText variant="bodyStrong" color={colors.danger}>
                      {formatMoney(accrued.total)}
                    </AppText>
                  </View>
                  <AppText variant="caption" color={colors.textMuted}>
                    {`${accrued.periods.map((x) => `${x.period.label}: ${formatMoney(x.estimate.totalCost)}`).join(' · ')} — wages ${formatMoney(accrued.gross)} + company taxes ${formatMoney(accrued.employerTaxes)} (est.)`}
                  </AppText>
                </View>
              ) : null}

              {period.pre ? (
                <AppText variant="caption" color={colors.textMuted}>
                  Paid before Gusto payroll and before the app tracked hours.
                </AppText>
              ) : (
                <View style={styles.cycleRow}>
                  {isAdmin ? (
                    <>
                      <View style={styles.cycleItem}>
                        <AppText variant="section" color={colors.textMuted}>
                          Submit
                        </AppText>
                        <AppText variant="bodyStrong">{formatPayrollDate(period.submitOn)}</AppText>
                      </View>
                      <View style={styles.cycleDivider} />
                    </>
                  ) : null}
                  <View style={styles.cycleItem}>
                    <AppText variant="section" color={colors.textMuted}>
                      Payday
                    </AppText>
                    <AppText variant="bodyStrong" color={colors.mintDeep}>
                      {formatPayrollDate(period.payOn)}
                    </AppText>
                  </View>
                </View>
              )}

              <AppText variant="caption" color={colors.textMuted}>
                {isAdmin
                  ? 'Gusto\'s two-week periods, Saturday to Friday. Payroll is submitted the Wednesday after a period closes and paid that Friday. Use the arrows to review past payrolls.'
                  : 'Two-week pay periods, Saturday to Friday, paid the Friday a week after the period ends. Use the arrows to see earlier periods.'}
              </AppText>

              {/* Recorded Gusto run for this period — the Financials labor
                  figure uses the ACTUAL withdrawal instead of the tax
                  estimate once this exists (see payroll_runs). */}
              {isAdmin && !period.pre ? (
                runFormOpen ? (
                  <View style={styles.runForm}>
                    <AppText variant="section" color={colors.textMuted}>
                      {editingRun ? 'Correct payroll run' : 'Record payroll run'}
                    </AppText>
                    <AppText variant="caption" color={colors.textMuted}>
                      From the Gusto pay receipt. “Total withdrawn” is the run&apos;s whole
                      withdrawal — net pay plus every tax, both sides. A regular run pays the
                      whole crew and marks the period paid; an off-cycle run (a correction for
                      one person, a schedule transition) counts in labor but never marks
                      anyone else&apos;s hours paid.
                    </AppText>
                    <View style={styles.runKindRow}>
                      <Chip
                        label="Regular"
                        tone="olive"
                        selected={runKind === 'regular'}
                        onPress={() => setRunKind('regular')}
                      />
                      <Chip
                        label="Off-cycle"
                        tone="olive"
                        selected={runKind === 'off_cycle'}
                        onPress={() => setRunKind('off_cycle')}
                      />
                    </View>
                    <AppText variant="section" color={colors.textMuted} style={styles.runLabel}>
                      Payday (YYYY-MM-DD)
                    </AppText>
                    <TextInput
                      value={runPayday}
                      onChangeText={setRunPayday}
                      placeholder="2026-08-24"
                      placeholderTextColor={colors.textMuted}
                      autoCapitalize="none"
                      style={styles.runInput}
                    />
                    <AppText variant="section" color={colors.textMuted} style={styles.runLabel}>
                      Gross wages
                    </AppText>
                    <TextInput
                      value={runGross}
                      onChangeText={setRunGross}
                      placeholder="0.00"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="decimal-pad"
                      style={styles.runInput}
                    />
                    <AppText variant="section" color={colors.textMuted} style={styles.runLabel}>
                      Total withdrawn by the bank
                    </AppText>
                    <TextInput
                      value={runWithdrawn}
                      onChangeText={setRunWithdrawn}
                      placeholder="0.00"
                      placeholderTextColor={colors.textMuted}
                      keyboardType="decimal-pad"
                      style={styles.runInput}
                    />
                    <AppText variant="section" color={colors.textMuted} style={styles.runLabel}>
                      Gusto receipt ID (optional)
                    </AppText>
                    <TextInput
                      value={runReceiptId}
                      onChangeText={setRunReceiptId}
                      placeholder="65640bd2-…"
                      placeholderTextColor={colors.textMuted}
                      autoCapitalize="none"
                      style={styles.runInput}
                    />
                    {runMessage ? (
                      <AppText variant="caption" color={colors.danger}>
                        {runMessage}
                      </AppText>
                    ) : null}
                    <View style={styles.runButtons}>
                      <Button
                        label="Cancel"
                        size="sm"
                        variant="secondary"
                        onPress={() => setRunFormOpen(false)}
                        disabled={runSaving}
                      />
                      {runSaving ? (
                        <ActivityIndicator color={colors.accentPrimary} />
                      ) : (
                        <Button label="Save run" size="sm" onPress={() => void saveRun()} />
                      )}
                    </View>
                  </View>
                ) : (
                  <>
                    {recordedRun ? (
                      <View style={styles.runRecordedRow}>
                        <View style={styles.runRecordedText}>
                          <AppText variant="caption" color={colors.mintDeep}>
                            {`Run recorded — ${formatMoney(recordedRun.total_withdrawn)} withdrawn, paid ${formatPayrollDate(recordedRun.payday)}`}
                          </AppText>
                          {recordedRun.receipt_id ? (
                            <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
                              {`Receipt ${recordedRun.receipt_id}`}
                            </AppText>
                          ) : null}
                        </View>
                        <Chip
                          label="Edit"
                          tone="olive"
                          onPress={() => openRunForm(recordedRun, 'regular')}
                        />
                      </View>
                    ) : null}
                    {/* Off-cycle runs sit beside the regular one: they are real
                        withdrawals (Financials counts them) but pay one person,
                        so they never stand in for the crew's run. */}
                    {offCycleRuns.map((run) => (
                      <View key={run.id} style={styles.runRecordedRow}>
                        <View style={styles.runRecordedText}>
                          <AppText variant="caption" color={colors.textMuted}>
                            {`Off-cycle run — ${formatMoney(run.total_withdrawn)} withdrawn, paid ${formatPayrollDate(run.payday)}`}
                          </AppText>
                          {run.receipt_id ? (
                            <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
                              {`Receipt ${run.receipt_id}`}
                            </AppText>
                          ) : null}
                        </View>
                        <Chip label="Edit" tone="olive" onPress={() => openRunForm(run, 'off_cycle')} />
                      </View>
                    ))}
                    <View style={styles.runButtons}>
                      <Button
                        label="Record off-cycle run"
                        size="sm"
                        variant="secondary"
                        onPress={() => openRunForm(null, 'off_cycle')}
                      />
                      {!recordedRun ? (
                        <Button
                          label="Record payroll run"
                          size="sm"
                          variant="secondary"
                          onPress={() => openRunForm(null, 'regular')}
                        />
                      ) : null}
                    </View>
                  </>
                )
              ) : null}
            </Card>

            {/* Manual logging — one sheet, any number of people, one save.
                Replaces "write the hours, pick a person, save, repeat". */}
            {!isAdmin ? null : logOpen ? (
              <LogHoursSheet
                title="Log hours"
                onCancel={() => {
                  setLogOpen(false);
                  setLogMessage(null);
                }}
                onSaved={(outcome) => {
                  const people = outcome.rows.filter((r) => r.ok).length;
                  setLogMessage(
                    `${formatHours(outcome.hours)} logged for ${people} ${people === 1 ? 'person' : 'people'} on ${formatPayrollDate(outcome.occurredOn)}.`,
                  );
                  if (outcome.ok) setLogOpen(false);
                  void load();
                }}
              />
            ) : (
              <View style={styles.logRow}>
                <Button
                  label="Log hours"
                  icon="add-circle"
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    setLogMessage(null);
                    setLogOpen(true);
                  }}
                />
                {logMessage ? (
                  <AppText variant="caption" color={colors.success} style={styles.logMessage}>
                    {logMessage}
                  </AppText>
                ) : (
                  <AppText variant="caption" color={colors.textMuted} style={styles.logMessage}>
                    Tick several people to log the same hours for each in one save.
                  </AppText>
                )}
              </View>
            )}

            {overview.employees.length === 0
              ? placeholder(isAdmin ? 'No hours in this period.' : 'You have no hours in this period.')
              : overview.employees.map((emp, index) => {
                  const open = openNames.has(emp.key);
                  return (
                    <FadeInUp key={emp.key} index={index}>
                      <Card style={styles.employeeCard}>
                        <AnimatedPressable
                          onPress={() => toggle(emp.key)}
                          haptic="tapLight"
                          scaleTo={0.995}
                          accessibilityRole="button"
                          accessibilityState={{ expanded: open }}
                          accessibilityLabel={emp.name}>
                          <View style={styles.employeeHeaderRow}>
                            <AppText variant="heading">{emp.name}</AppText>
                            <Ionicons
                              name={open ? 'chevron-down' : 'chevron-forward'}
                              size={16}
                              color={colors.textMuted}
                            />
                          </View>
                          <View style={styles.overviewGrid}>
                            <View style={styles.employeeTile}>
                              <AppText variant="section" color={colors.textMuted}>
                                {period.current ? 'This payroll' : 'Period'}
                              </AppText>
                              <AppText
                                variant="numeric"
                                style={[styles.tileValue, tileFit(formatHours(emp.periodHours))]}
                                numberOfLines={1}>
                                {formatHours(emp.periodHours)}
                              </AppText>
                            </View>
                            {isAdmin ? (
                            <View style={styles.employeeTile}>
                              <AppText variant="section" color={colors.textMuted}>
                                {isPaid ? 'Paid' : 'Pay due'}
                              </AppText>
                              <AppText
                                variant="numeric"
                                style={[styles.tileValue, tileFit(`${formatMoney(emp.periodPay)}${emp.periodPayIncomplete ? '*' : ''}`)]}
                                numberOfLines={1}>
                                {formatMoney(emp.periodPay)}
                                {emp.periodPayIncomplete ? '*' : ''}
                              </AppText>
                            </View>
                            ) : null}
                            <View style={styles.employeeTile}>
                              <AppText variant="section" color={colors.textMuted}>
                                YTD
                              </AppText>
                              <AppText
                                variant="numeric"
                                style={[styles.tileValue, tileFit(formatHours(emp.ytdHours))]}
                                numberOfLines={1}>
                                {formatHours(emp.ytdHours)}
                              </AppText>
                            </View>
                          </View>
                          {isAdmin && emp.periodPayIncomplete ? (
                            <AppText
                              variant="caption"
                              color={colors.textMuted}
                              style={styles.rateWarning}>
                              * some hours have no pay rate — actual pay is higher.
                            </AppText>
                          ) : null}
                        </AnimatedPressable>

                        {open ? (
                          <View style={styles.jobList}>
                            <View style={styles.jobHeaderRow}>
                              <AppText variant="section" color={colors.textMuted}>
                                Job
                              </AppText>
                              <View style={styles.jobNumbers}>
                                <AppText
                                  variant="section"
                                  color={colors.textMuted}
                                  style={styles.jobColPaid}>
                                  Paid before
                                </AppText>
                                <AppText
                                  variant="section"
                                  color={colors.textMuted}
                                  style={styles.jobColPeriod}>
                                  {period.current ? 'This payroll' : 'This period'}
                                </AppText>
                              </View>
                            </View>
                            {emp.jobs.map((job) => (
                              <View key={job.jobId ?? 'none'} style={styles.jobRow}>
                                {job.jobId ? (
                                  // The DC-26### chip is a link: opens the job
                                  // scrolled to its hours section.
                                  <AnimatedPressable
                                    onPress={() => openJob(job.jobId as string)}
                                    haptic="tapLight"
                                    scaleTo={0.96}
                                    hitSlop={6}
                                    accessibilityRole="link"
                                    accessibilityLabel={`Open ${job.label} hours`}
                                    style={({ pressed }) => [
                                      styles.jobLink,
                                      { backgroundColor: pressed ? hr.fg : hr.bg },
                                    ]}>
                                    {({ pressed }: { pressed: boolean }) => (
                                      <>
                                        <AppText
                                          variant="caption"
                                          color={pressed ? colors.textInverse : hr.deep}
                                          numberOfLines={1}
                                          style={styles.jobLinkText}>
                                          {job.label}
                                        </AppText>
                                        <Ionicons
                                          name="chevron-forward"
                                          size={12}
                                          color={pressed ? colors.textInverse : hr.fg}
                                        />
                                      </>
                                    )}
                                  </AnimatedPressable>
                                ) : (
                                  <Pill
                                    label={job.label}
                                    bg={colors.slateSoft}
                                    fg={colors.slateDeep}
                                    style={styles.jobChip}
                                  />
                                )}
                                <View style={styles.jobNumbers}>
                                  <AppText
                                    variant="caption"
                                    color={colors.textMuted}
                                    style={[styles.jobNumber, styles.jobColPaid]}>
                                    {job.paidHours > 0 ? formatHours(job.paidHours) : '—'}
                                  </AppText>
                                  <AppText
                                    variant="bodyStrong"
                                    style={[styles.jobNumber, styles.jobColPeriod]}>
                                    {job.periodHours > 0 ? formatHours(job.periodHours) : '—'}
                                  </AppText>
                                </View>
                              </View>
                            ))}
                            <AppText
                              variant="caption"
                              color={colors.textMuted}
                              style={styles.jobListHint}>
                              &quot;Paid before&quot; = hours on the job from earlier,
                              already-paid periods — carry-over jobs show both sides.
                              Tap a job to open it at its hours.
                            </AppText>
                          </View>
                        ) : null}

                        {open && isAdmin ? (
                          <View style={styles.jobList}>
                            {emp.openShifts.length > 0 ? (
                              <>
                                <AppText variant="section" color={colors.danger}>
                                  Still clocked in — not counted until closed
                                </AppText>
                                {emp.openShifts.map((shift) =>
                                  renderEntry(emp.key, openShiftEditable(shift), {
                                    title: `Since ${formatPayrollDate(zonedDate(shift.clockIn))} ${zonedTime(shift.clockIn)}`,
                                    job: jobLabel(shift.jobId),
                                    hours: 'open',
                                    note: shift.note,
                                    warn: true,
                                  }),
                                )}
                              </>
                            ) : null}
                            <AppText variant="section" color={colors.textMuted}>
                              {period.current ? 'Entries this payroll' : 'Entries this period'} — tap to edit
                            </AppText>
                            {emp.periodEntries.length === 0 ? (
                              <AppText variant="caption" color={colors.textMuted}>
                                No entries in this period.
                              </AppText>
                            ) : (
                              emp.periodEntries.map((entry) =>
                                renderEntry(emp.key, entryEditable(entry), {
                                  title:
                                    entry.source === 'clock' && entry.clockIn && entry.clockOut
                                      ? `${formatPayrollDate(entry.date)} · ${zonedTime(entry.clockIn)}–${zonedTime(entry.clockOut)}`
                                      : formatPayrollDate(entry.date),
                                  job: jobLabel(entry.jobId),
                                  hours: formatHours(entry.hours),
                                  note: entry.note,
                                  warn: false,
                                }),
                              )
                            )}
                            {cardMessage?.key === emp.key ? (
                              <AppText variant="caption" color={colors.success}>
                                {cardMessage.text}
                              </AppText>
                            ) : null}
                            {addForKey === emp.key && emp.email ? (
                              <LogHoursSheet
                                title={`Add hours for ${emp.name}`}
                                defaultEmails={[emp.email]}
                                onCancel={() => setAddForKey(null)}
                                onSaved={(outcome) => {
                                  if (outcome.ok) setAddForKey(null);
                                  setCardMessage({
                                    key: emp.key,
                                    text: `${formatHours(outcome.hours)} added on ${formatPayrollDate(outcome.occurredOn)}.`,
                                  });
                                  void load();
                                }}
                              />
                            ) : emp.email ? (
                              <View style={styles.logRow}>
                                <Button
                                  label={`Add hours for ${emp.name.split(' ')[0]}`}
                                  icon="add-circle"
                                  size="sm"
                                  variant="secondary"
                                  onPress={() => {
                                    setEditingKey(null);
                                    setCardMessage(null);
                                    setAddForKey(emp.key);
                                  }}
                                />
                              </View>
                            ) : (
                              <AppText variant="caption" color={colors.textMuted}>
                                These rows have no login attached, so new hours can&apos;t be added to this name —
                                add them under the person&apos;s roster name instead.
                              </AppText>
                            )}
                          </View>
                        ) : null}
                      </Card>
                    </FadeInUp>
                  );
                })}
          </>
        )}
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  runForm: {
    gap: spacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
  },
  runLabel: {
    marginTop: spacing.xs,
  },
  runInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.sm,
    color: colors.textPrimary,
    fontSize: 15,
    backgroundColor: colors.surfaceSunk,
  },
  runButtons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  runKindRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  runRecordedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
  },
  runRecordedText: {
    flex: 1,
  },
  periodCard: {
    gap: spacing.sm,
  },
  periodPagerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  periodLabelWrap: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  stateChip: {
    marginTop: 2,
  },
  taxBox: {
    gap: 2,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  taxRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: spacing.md,
  },
  tileRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  cycleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radii.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    marginTop: spacing.xs,
  },
  cycleItem: {
    flex: 1,
    gap: 2,
  },
  cycleDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
    backgroundColor: colors.border,
    marginHorizontal: spacing.sm,
  },
  overviewGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: spacing.md,
  },
  employeeTile: {
    width: '33.33%',
    gap: 2,
    paddingRight: spacing.sm,
  },
  tileValue: {
    fontSize: 20,
    lineHeight: 25,
  },
  employeeCard: {
    gap: spacing.sm,
  },
  employeeHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  rateWarning: {
    marginTop: spacing.xs,
  },
  jobList: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  jobHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  jobNumbers: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  jobColPaid: {
    width: 84,
    textAlign: 'right',
  },
  jobColPeriod: {
    width: 92,
    textAlign: 'right',
  },
  jobRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  jobChip: {
    flexShrink: 1,
  },
  jobLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    borderRadius: radii.pill,
    paddingLeft: spacing.sm + 2,
    paddingRight: spacing.xs + 2,
    paddingVertical: spacing.xs,
    flexShrink: 1,
  },
  jobLinkText: {
    flexShrink: 1,
  },
  pagerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.xs + 2,
  },
  pagerChipDisabled: {
    opacity: 0.45,
  },
  logRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  logMessage: {
    flex: 1,
  },
  jobNumber: {
    fontVariant: ['tabular-nums'],
  },
  jobListHint: {
    marginTop: spacing.xs,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  entryBody: {
    flex: 1,
    gap: 1,
  },
});

// A render error replaces only this screen; the header / tab bar stay (2026-12-07).
export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
