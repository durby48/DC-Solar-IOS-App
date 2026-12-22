/**
 * Hours tab data — the payroll overview for admins (Devon + Isaiah), and each
 * employee's own hours (RLS returns only their rows) since 2026-10-13.
 *
 * Combines BOTH hour sources the app already uses for labor math:
 *   - employee_hours rows (manual logs; hours × their stamped rate)
 *   - completed time_entries (clock in/out; duration × roster pay_rate)
 *
 * Pay cycle: a period is SUBMITTED the Wednesday after it closes and PAID the
 * Friday a week after it closes. Since 2026-10-14 the periods are Gusto's own:
 * two weeks, Saturday to Friday (see HISTORICAL_PERIODS / BIWEEKLY_ANCHOR
 * below): Sep 26 – Oct 9 was paid Fri Oct 16, Oct 10 – 23 is paid Fri Oct 30.
 *
 * Everything before 2026-07-18 was paid out and reconciled before this tab
 * existed — it appears as one "Before Jul 18" bucket. The tab can page
 * through every period; jobs that span periods (e.g. DC-26011 removal paid
 * before 7/18, reinstall after) show a per-job split of hours already paid
 * vs. this period.
 */

import { todayISO } from '@/lib/dates';
import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';

/**
 * Calendar day of a clock-in, in Kansas City time (2026-09-12). Payroll
 * periods are local days, and `clock_in.slice(0, 10)` was the UTC day — an
 * evening clock-in after 7 pm CDT landed on tomorrow's date, which at a
 * period boundary moved the shift into the wrong payroll. lib/financials.ts
 * already buckets this way; the two now agree.
 */
function localDay(timestamp: string): string {
  return new Date(timestamp).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
}

/** Gusto's first pay period starts here (2026-10-14: the app's hours go back to it and match the stubs). */
const FIRST_PERIOD_START = '2026-06-18';
/**
 * PAY PERIODS (2026-10-14, Devon: "the Gusto period dates are gold standard"):
 * two weeks, SATURDAY → FRIDAY, exactly as Gusto prints them, paid the Friday
 * a week after the period closes (submitted the Wednesday before that):
 * Aug 29 – Sep 11 (paid Sep 18), Sep 12 – 25 (Oct 2), Sep 26 – Oct 9 (Oct 16),
 * Oct 10 – 23 (Oct 30), …  Recorded runs carry the same dates (payroll_runs).
 *
 * Before Aug 29 the periods are the ones Gusto actually ran: Jun 18 – Jul 3,
 * Jul 4 – 17, the Jul 18 – Aug 3 catch-up, Aug 4 – 17 and the Aug 18 – 28
 * transition run.
 * (Until 2026-10-14 the app used Monday → Sunday from Aug 31.)
 */
const HISTORICAL_PERIODS: [string, string][] = [
  ['2026-06-18', '2026-07-03'],
  ['2026-07-04', '2026-07-17'],
  ['2026-07-18', '2026-08-03'],
  ['2026-08-04', '2026-08-17'],
  ['2026-08-18', '2026-08-28'],
];
/** First Saturday of the regular two-week Saturday–Friday cycle (Gusto's). */
const BIWEEKLY_ANCHOR = '2026-08-29';
const DAY_MS = 86_400_000;

export interface PayrollPeriod {
  /** YYYY-MM-DD inclusive ('' for the pre-tracking bucket's open start). */
  start: string;
  /** YYYY-MM-DD, inclusive. */
  end: string;
  /** Compact display label, e.g. "Jul 18 – Aug 3" or "Before Jul 18". */
  label: string;
  /** True for the period containing today. */
  current: boolean;
  /** True for the paid-before-tracking bucket. */
  pre: boolean;
  /**
   * The Wednesday after the period ends — the day Devon submits payroll.
   * Null for the pre-tracking bucket (paid via the old spreadsheet).
   */
  submitOn: string | null;
  /** The Friday after the period ends — the day the crew is actually paid. */
  payOn: string | null;
}

/**
 * Where a period sits in the payroll cycle:
 *   current         — still accruing hours
 *   awaiting-submit — period closed, Devon hasn't submitted it yet
 *   submitted       — submitted, payday hasn't arrived
 *   paid            — payday has passed (or it predates tracking)
 */
export type PayrollState = 'current' | 'awaiting-submit' | 'submitted' | 'paid';

const WEDNESDAY = 3;
const FRIDAY = 5;

/** First date strictly AFTER `afterIso` that falls on `targetDow` (0=Sun). */
function nextDayOfWeek(afterIso: string, targetDow: number): string {
  const ms = dayMs(afterIso);
  const dow = new Date(ms).getUTCDay();
  const delta = ((targetDow - dow + 7) % 7) || 7;
  return isoFromMs(ms + delta * DAY_MS);
}

export function payrollState(period: PayrollPeriod, todayIso?: string): PayrollState {
  // Local date, not UTC (2026-09-12): a period "closed" 7 hours early before.
  const today = todayIso ?? todayISO();
  if (period.pre) return 'paid';
  if (today <= period.end) return 'current';
  if (period.submitOn && today < period.submitOn) return 'awaiting-submit';
  if (period.payOn && today < period.payOn) return 'submitted';
  return 'paid';
}

/** "Fri, Aug 7" — the format used on the payroll card. */
export function formatPayrollDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** Noon-UTC epoch for a YYYY-MM-DD (avoids timezone off-by-one). */
function dayMs(iso: string): number {
  return new Date(`${iso}T12:00:00Z`).getTime();
}

function isoFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** "2026-07-18" → "Jul 18". */
function monthDay(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function rangeLabel(start: string, end: string): string {
  return `${monthDay(start)} – ${monthDay(end)}`;
}

/**
 * Every payroll period from the pre-tracking bucket through the period
 * containing today, oldest first (the current period is always last).
 */
export function listPayrollPeriods(todayIso?: string): PayrollPeriod[] {
  const today = todayIso ?? todayISO();
  const preEnd = isoFromMs(dayMs(FIRST_PERIOD_START) - DAY_MS);
  const periods: PayrollPeriod[] = [
    {
      start: '',
      end: preEnd,
      label: `Before ${monthDay(FIRST_PERIOD_START)}`,
      current: false,
      pre: true,
      submitOn: null,
      payOn: null,
    },
  ];
  // The periods as Gusto actually ran them before the Saturday–Friday cycle.
  for (const [start, end] of HISTORICAL_PERIODS) {
    periods.push({
      start,
      end,
      label: rangeLabel(start, end),
      current: today >= start && today <= end,
      pre: false,
      submitOn: nextDayOfWeek(end, WEDNESDAY),
      payOn: nextDayOfWeek(end, FRIDAY),
    });
  }
  let startMs = dayMs(BIWEEKLY_ANCHOR);
  while (isoFromMs(startMs) <= today) {
    const start = isoFromMs(startMs);
    const end = isoFromMs(startMs + 13 * DAY_MS);
    periods.push({
      start,
      end,
      label: rangeLabel(start, end),
      current: today >= start && today <= end,
      pre: false,
      submitOn: nextDayOfWeek(end, WEDNESDAY),
      payOn: nextDayOfWeek(end, FRIDAY),
    });
    startMs += 14 * DAY_MS;
  }
  return periods;
}

/** One normalized hour entry from either source. */
export interface RawHourEntry {
  /** Row id in its source table (employee_hours or time_entries). */
  id: string;
  /** 'logged' = employee_hours (total hours), 'clock' = a completed time_entries shift. */
  source: 'logged' | 'clock';
  /**
   * Who it belongs to. Grouping key on the Hours tab: the login email when the
   * row has one, else the stored name. (2026-11-07: grouping by the NAME stored
   * on each row split one person into two cards whenever a logged row's name
   * differed from the roster's — Harry's hours "not synced".)
   */
  personKey: string;
  email: string | null;
  name: string;
  date: string; // YYYY-MM-DD
  hours: number;
  rate: number | null;
  jobId: string | null;
  note: string | null;
  /** Clock shifts only. */
  clockIn?: string;
  clockOut?: string;
}

/** A punch still open (clocked in, never out). Shown so it can be fixed; never counted. */
export interface OpenShift {
  id: string;
  personKey: string;
  email: string | null;
  name: string;
  clockIn: string;
  jobId: string | null;
  note: string | null;
}

/** One person on the payroll roster (employees table), for the forecast. */
export interface RosterPerson {
  /** Lowercased login email — the same key as RawHourEntry.personKey. */
  email: string;
  name: string;
  rate: number | null;
  /**
   * Hours Gusto pays every two-week period whatever is logged (salaried
   * owners: 80, Devon 2026-12-22). Null = hourly, paid for logged hours.
   */
  salaryPeriodHours: number | null;
  /**
   * First day this person is no longer on payroll (employees.off_payroll_on,
   * Devon 2026-12-22). The forecast projects no hours on or after it; hours
   * they actually logged before it still count. Null = on payroll.
   */
  offPayrollOn: string | null;
}

export interface HoursData {
  entries: RawHourEntry[];
  openShifts: OpenShift[];
  /** job id → DC-26### (or name) label. */
  jobLabels: Map<string, string>;
  /** Everyone with an employees row (not test accounts). */
  roster: RosterPerson[];
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Fetch every hour entry once, normalized. The screen aggregates per
 * selected period client-side (instant period switching). Null on any
 * fetch failure (non-admin RLS / offline).
 */
export async function fetchHoursData(): Promise<HoursData | null> {
  try {
    const [hoursRes, timeRes, employeesRes, jobsRes] = await Promise.all([
      supabase
        .from('employee_hours')
        .select('id, employee, email, hours, rate, occurred_on, job_id, description')
        .eq('company', COMPANY),
      supabase
        .from('time_entries')
        .select('id, employee, clock_in, clock_out, job_id, note')
        .eq('company', COMPANY),
      supabase
        .from('employees')
        .select('email, display_name, pay_rate, salary_period_hours, off_payroll_on')
        .eq('is_test', false),
      supabase.from('jobs').select('id, job_number, name').eq('company', COMPANY),
    ]);
    if (hoursRes.error || timeRes.error || employeesRes.error || jobsRes.error) return null;

    const nameByEmail = new Map<string, string>();
    const rateByEmail = new Map<string, number>();
    const roster: RosterPerson[] = [];
    for (const row of (employeesRes.data ?? []) as {
      email: string | null;
      display_name: string | null;
      pay_rate: unknown;
      salary_period_hours: unknown;
      off_payroll_on: string | null;
    }[]) {
      const email = row.email?.toLowerCase();
      if (!email) continue;
      if (row.display_name) nameByEmail.set(email, row.display_name);
      if (row.pay_rate != null) rateByEmail.set(email, num(row.pay_rate));
      const salary = num(row.salary_period_hours);
      roster.push({
        email,
        name: row.display_name ?? email,
        rate: row.pay_rate != null && num(row.pay_rate) > 0 ? num(row.pay_rate) : null,
        salaryPeriodHours: salary > 0 ? salary : null,
        offPayrollOn: row.off_payroll_on ?? null,
      });
    }

    const jobLabels = new Map<string, string>();
    for (const job of (jobsRes.data ?? []) as {
      id: string;
      job_number: string | null;
      name: string | null;
    }[]) {
      jobLabels.set(job.id, job.job_number ?? job.name ?? 'Job');
    }

    const entries: RawHourEntry[] = [];
    const openShifts: OpenShift[] = [];

    // Rows with no email (P&L import / console rows) can still match a roster
    // person by name, so they join that person's card instead of a twin.
    const emailByName = new Map<string, string>();
    for (const [email, name] of nameByEmail) emailByName.set(name.trim().toLowerCase(), email);

    for (const row of (hoursRes.data ?? []) as {
      id: string;
      employee: string | null;
      email: string | null;
      hours: unknown;
      rate: unknown;
      occurred_on: string | null;
      job_id: string | null;
      description: string | null;
    }[]) {
      const hours = num(row.hours);
      if (!(hours > 0) || !row.occurred_on) continue;
      const email =
        row.email?.toLowerCase() ??
        (row.employee ? (emailByName.get(row.employee.trim().toLowerCase()) ?? null) : null);
      // The roster name wins over the name stored on the row: one person, one card.
      const name =
        (email ? nameByEmail.get(email) : undefined) ?? row.employee ?? row.email ?? 'Unassigned';
      const rate = num(row.rate) > 0 ? num(row.rate) : (email ? rateByEmail.get(email) : undefined);
      entries.push({
        id: row.id,
        source: 'logged',
        personKey: email ?? `name:${name.trim().toLowerCase()}`,
        email,
        name,
        date: row.occurred_on,
        hours,
        rate: rate ?? null,
        jobId: row.job_id,
        note: row.description,
      });
    }

    for (const row of (timeRes.data ?? []) as {
      id: string;
      employee: string | null; // email
      clock_in: string | null;
      clock_out: string | null;
      job_id: string | null;
      note: string | null;
    }[]) {
      if (!row.clock_in) continue;
      const email = row.employee?.toLowerCase() ?? null;
      const name = (email ? nameByEmail.get(email) : null) ?? row.employee ?? 'Unassigned';
      const personKey = email ?? `name:${name.trim().toLowerCase()}`;
      if (!row.clock_out) {
        // Still clocked in. Never counted (no end), but surfaced so an admin
        // can close or delete it — a forgotten clock-out used to just vanish.
        openShifts.push({ id: row.id, personKey, email, name, clockIn: row.clock_in, jobId: row.job_id, note: row.note });
        continue;
      }
      const ms = new Date(row.clock_out).getTime() - new Date(row.clock_in).getTime();
      if (!Number.isFinite(ms) || ms <= 0) continue;
      entries.push({
        id: row.id,
        source: 'clock',
        personKey,
        email,
        name,
        date: localDay(row.clock_in),
        hours: ms / 3_600_000,
        rate: email ? (rateByEmail.get(email) ?? null) : null,
        jobId: row.job_id,
        note: row.note,
        clockIn: row.clock_in,
        clockOut: row.clock_out,
      });
    }

    return { entries, openShifts, jobLabels, roster };
  } catch {
    return null;
  }
}

export interface EmployeeJobHours {
  /**
   * jobs.id — the Hours tab links each per-job row to
   * `/job/[id]?focus=hours`, so this must be the real uuid. Null for hours
   * logged with no job ("No job" row, which is not a link).
   */
  jobId: string | null;
  /** DC-26### when known, else job name, else "No job". */
  label: string;
  /** Hours inside the viewed period. */
  periodHours: number;
  /** Hours dated before the viewed period started (already paid). */
  paidHours: number;
}

export interface EmployeeHoursSummary {
  /** Stable per-person key (email, or name: when the rows carry no email). */
  key: string;
  email: string | null;
  name: string;
  /** Every entry inside the viewed period, newest first — what the admin edits. */
  periodEntries: RawHourEntry[];
  /** Punches still open for this person (any date). */
  openShifts: OpenShift[];
  ytdHours: number;
  periodHours: number;
  /** Dollars for the period: hours × rate per entry. */
  periodPay: number;
  /** True when some period hours had no known rate (pay is understated). */
  periodPayIncomplete: boolean;
  /** Jobs touched in or before the period, biggest period share first. */
  jobs: EmployeeJobHours[];
}

export interface HoursOverview {
  period: PayrollPeriod;
  employees: EmployeeHoursSummary[];
  totalPeriodHours: number;
  totalPeriodPay: number;
}

/** Aggregate the raw entries for one payroll period (pure, instant). */
export function summarizePeriod(data: HoursData, period: PayrollPeriod): HoursOverview {
  const year = period.end.slice(0, 4);

  interface JobBucket {
    periodHours: number;
    paidHours: number;
  }
  interface Bucket {
    email: string | null;
    name: string;
    ytdHours: number;
    periodHours: number;
    periodPay: number;
    periodPayIncomplete: boolean;
    jobs: Map<string, JobBucket>; // '' = no job
    periodEntries: RawHourEntry[];
    openShifts: OpenShift[];
  }
  const people = new Map<string, Bucket>();
  const bucketFor = (key: string, email: string | null, name: string): Bucket => {
    let b = people.get(key);
    if (!b) {
      b = {
        email,
        name,
        ytdHours: 0,
        periodHours: 0,
        periodPay: 0,
        periodPayIncomplete: false,
        jobs: new Map(),
        periodEntries: [],
        openShifts: [],
      };
      people.set(key, b);
    }
    return b;
  };

  for (const shift of data.openShifts ?? []) {
    bucketFor(shift.personKey, shift.email, shift.name).openShifts.push(shift);
  }

  for (const entry of data.entries) {
    const b = bucketFor(entry.personKey, entry.email, entry.name);
    if (entry.date.startsWith(year)) b.ytdHours += entry.hours;

    const inPeriod = entry.date >= period.start && entry.date <= period.end;
    const beforePeriod = period.start !== '' && entry.date < period.start;
    if (inPeriod) {
      b.periodEntries.push(entry);
      b.periodHours += entry.hours;
      if (entry.rate != null && entry.rate > 0) b.periodPay += entry.hours * entry.rate;
      else b.periodPayIncomplete = true;
    }
    if (inPeriod || beforePeriod) {
      const key = entry.jobId ?? '';
      const jb = b.jobs.get(key) ?? { periodHours: 0, paidHours: 0 };
      if (inPeriod) jb.periodHours += entry.hours;
      else jb.paidHours += entry.hours;
      b.jobs.set(key, jb);
    }
  }

  const employees: EmployeeHoursSummary[] = [...people.entries()]
    .map(([key, b]) => ({
      key,
      email: b.email,
      name: b.name,
      periodEntries: [...b.periodEntries].sort(
        (x, y) => y.date.localeCompare(x.date) || (y.clockIn ?? '').localeCompare(x.clockIn ?? ''),
      ),
      openShifts: b.openShifts,
      ytdHours: b.ytdHours,
      periodHours: b.periodHours,
      periodPay: b.periodPay,
      periodPayIncomplete: b.periodPayIncomplete,
      jobs: [...b.jobs.entries()]
        .filter(([, jb]) => jb.periodHours > 0 || jb.paidHours > 0)
        .map(([key, jb]) => ({
          jobId: key === '' ? null : key,
          label: key === '' ? 'No job' : (data.jobLabels.get(key) ?? 'Job'),
          periodHours: jb.periodHours,
          paidHours: jb.paidHours,
        }))
        .sort((a, b2) => b2.periodHours - a.periodHours || b2.paidHours - a.paidHours),
    }))
    .filter((e) => e.periodHours > 0 || e.ytdHours > 0 || e.openShifts.length > 0)
    .sort((a, b2) => b2.periodHours - a.periodHours || b2.ytdHours - a.ytdHours);

  let totalPeriodHours = 0;
  let totalPeriodPay = 0;
  for (const e of employees) {
    totalPeriodHours += e.periodHours;
    totalPeriodPay += e.periodPay;
  }

  return { period, employees, totalPeriodHours, totalPeriodPay };
}

// ---------------------------------------------------------------------------
// Company payroll taxes (employer burden) — forecast per period (2026-10-14)
// ---------------------------------------------------------------------------

/**
 * Employer payroll taxes, 2026. Social Security + Medicare apply to every dollar;
 * the two unemployment taxes stop once an employee's wages for the year pass the
 * wage base — which is why the burden on Gusto receipts falls through the year
 * (10.63% in July, 9.4% on the Oct 16 run). Checked against the Oct 16 receipt:
 * this model lands within ~2% of Gusto's employer taxes (it slightly overstates,
 * because wages paid before the app tracked hours are not in the YTD).
 * Missouri's UI wage base is $9,000 for 2026 (Missouri DES; was $9,500 in 2025).
 */
export const EMPLOYER_TAX_2026 = {
  ssMedicare: 0.0765,
  futaRate: 0.006,
  futaWageBase: 7000,
  moUiRate: 0.02376,
  moUiWageBase: 9000,
} as const;

export interface PayrollTaxEstimate {
  gross: number;
  ssMedicare: number;
  futa: number;
  moUi: number;
  employerTaxes: number;
  /** gross + employer taxes — roughly what Gusto will withdraw (net pay + all taxes). */
  totalCost: number;
}

// ---------------------------------------------------------------------------
// Payroll forecast (2026-12-22, Devon): what is accrued so far and what the
// whole period will cost. Before this the Hours tab showed logged hours ×
// rate only, so early in a period the owners' salaries and the rest of the
// crew's period were missing from the estimate.
// ---------------------------------------------------------------------------

/** Fixed-date days the crew is off (MM-DD). The crew otherwise works Monday–Saturday. */
const CREW_HOLIDAYS = ['01-01', '07-04', '12-25'];
/** How many finished periods set each hourly person's pace. */
const PACE_PERIODS = 3;

function dayOfWeek(iso: string): number {
  return new Date(dayMs(iso)).getUTCDay();
}

function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  for (let ms = dayMs(start); ms <= dayMs(end); ms += DAY_MS) out.push(isoFromMs(ms));
  return out;
}

/** A day the hourly crew normally works: Monday–Saturday, not a fixed holiday. */
function isCrewWorkDay(iso: string): boolean {
  return dayOfWeek(iso) !== 0 && !CREW_HOLIDAYS.includes(iso.slice(5));
}

/** A salaried day: Monday–Friday (80 h = ten 8-hour weekdays). */
function isSalaryDay(iso: string): boolean {
  const d = dayOfWeek(iso);
  return d >= 1 && d <= 5;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Employer taxes on each person's wages for one run. The unemployment wage
 * bases count wages already paid in the same calendar year — the year of the
 * PAYDAY, as Gusto files it, so a late-December period paid in January starts
 * the bases over.
 */
function employerTaxesOn(people: { gross: number; ytdBefore: number }[]): PayrollTaxEstimate {
  const t = EMPLOYER_TAX_2026;
  let gross = 0;
  let futaWages = 0;
  let moWages = 0;
  for (const p of people) {
    if (!(p.gross > 0)) continue;
    gross += p.gross;
    futaWages += Math.max(0, Math.min(p.gross, t.futaWageBase - p.ytdBefore));
    moWages += Math.max(0, Math.min(p.gross, t.moUiWageBase - p.ytdBefore));
  }
  const ssMedicare = round2(gross * t.ssMedicare);
  const futa = round2(futaWages * t.futaRate);
  const moUi = round2(moWages * t.moUiRate);
  const employerTaxes = round2(ssMedicare + futa + moUi);
  return { gross: round2(gross), ssMedicare, futa, moUi, employerTaxes, totalCost: round2(gross + employerTaxes) };
}

export interface ForecastPerson {
  key: string;
  name: string;
  rate: number | null;
  /** Paid a fixed number of hours a period (employees.salary_period_hours). */
  salaried: boolean;
  /** Hours logged inside the period so far. */
  loggedHours: number;
  /** Paid hours earned through today (salaried: by weekdays gone). */
  accruedHours: number;
  /** Paid hours expected for the whole period. */
  projectedHours: number;
  accruedGross: number;
  projectedGross: number;
  /** Hourly only: hours per crew work day over the last finished periods. */
  pacePerDay: number | null;
}

export interface PayrollForecast {
  period: PayrollPeriod;
  /** The last day counted as worked (today, or the period end once it closed). */
  asOf: string;
  finished: boolean;
  /** Crew work days (Mon–Sat, no holidays) still ahead in the period. */
  workDaysLeft: number;
  workDaysTotal: number;
  people: ForecastPerson[];
  /** Wages earned through today + their employer taxes. */
  accrued: PayrollTaxEstimate;
  /** The whole period: salaries in full + hourly logged + hourly pace for the days left. */
  projected: PayrollTaxEstimate;
}

/**
 * Forecast one period's payroll.
 *  - Salaried people (Devon and Isaiah, 2026-12-22): always their fixed hours
 *    (80) × rate for the period, whatever they log; accrued by weekdays gone.
 *  - Hourly people: logged hours × rate so far, plus their own pace (hours per
 *    work day over the last three finished periods) × the work days left.
 *  - Employer taxes per person with the payday-year wage bases.
 */
export function forecastPayroll(
  data: HoursData,
  period: PayrollPeriod,
  periods: PayrollPeriod[],
  todayIso?: string,
): PayrollForecast {
  const today = todayIso ?? todayISO();
  const empty = employerTaxesOn([]);
  if (period.pre || !period.start) {
    return { period, asOf: period.end, finished: true, workDaysLeft: 0, workDaysTotal: 0, people: [], accrued: empty, projected: empty };
  }
  const finished = today > period.end;
  const asOf = finished ? period.end : today;
  const days = daysBetween(period.start, period.end);
  const workDays = days.filter(isCrewWorkDay);
  const workDaysLeft = workDays.filter((d) => d > asOf).length;
  const salaryDays = days.filter(isSalaryDay);
  const salaryDaysGone = salaryDays.filter((d) => d <= asOf).length;
  const salaryShare = finished ? 1 : salaryDays.length ? salaryDaysGone / salaryDays.length : 0;

  const roster = new Map((data.roster ?? []).map((r) => [r.email, r]));
  const inRange = (e: RawHourEntry, start: string, end: string) => e.date >= start && e.date <= end;

  // Earlier periods: the pace window and the payday-year wages already paid.
  const idx = periods.findIndex((p) => p.start === period.start && p.end === period.end);
  const earlier = (idx >= 0 ? periods.slice(0, idx) : periods.filter((p) => p.end < period.start)).filter(
    (p) => !p.pre && p.start,
  );
  const paceWindow = earlier.slice(-PACE_PERIODS);
  const paceWorkDays = paceWindow.reduce((s, p) => s + daysBetween(p.start, p.end).filter(isCrewWorkDay).length, 0);
  const payYear = (period.payOn ?? period.end).slice(0, 4);
  const sameYearEarlier = earlier.filter((p) => (p.payOn ?? p.end).slice(0, 4) === payYear);

  interface Acc { name: string; rate: number | null; logged: number; loggedPay: number; paceHours: number; ytdPay: number }
  const acc = new Map<string, Acc>();
  const get = (key: string, name: string, rate: number | null): Acc => {
    let a = acc.get(key);
    if (!a) {
      a = { name, rate, logged: 0, loggedPay: 0, paceHours: 0, ytdPay: 0 };
      acc.set(key, a);
    }
    if (a.rate == null && rate != null) a.rate = rate;
    return a;
  };
  // Salaried people still on payroll appear even with nothing logged yet.
  for (const r of roster.values()) {
    if (r.salaryPeriodHours && !(r.offPayrollOn && r.offPayrollOn <= period.start)) get(r.email, r.name, r.rate);
  }

  for (const e of data.entries) {
    const r = roster.get(e.personKey);
    const rate = e.rate ?? r?.rate ?? null;
    const pay = rate != null && rate > 0 ? e.hours * rate : 0;
    if (inRange(e, period.start, period.end)) {
      const a = get(e.personKey, r?.name ?? e.name, r?.rate ?? e.rate);
      a.logged += e.hours;
      a.loggedPay += pay;
    }
    if (paceWindow.some((p) => inRange(e, p.start, p.end))) get(e.personKey, r?.name ?? e.name, r?.rate ?? e.rate).paceHours += e.hours;
    if (sameYearEarlier.some((p) => inRange(e, p.start, p.end))) get(e.personKey, r?.name ?? e.name, r?.rate ?? e.rate).ytdPay += pay;
  }

  const people: ForecastPerson[] = [];
  const accruedTax: { gross: number; ytdBefore: number }[] = [];
  const projectedTax: { gross: number; ytdBefore: number }[] = [];
  for (const [key, a] of acc) {
    const offOn = roster.get(key)?.offPayrollOn ?? null;
    // Gone before this period started: nothing is projected (logged hours still count below).
    const salary = offOn && offOn <= period.start ? null : (roster.get(key)?.salaryPeriodHours ?? null);
    let accruedHours: number;
    let projectedHours: number;
    let accruedGross: number;
    let projectedGross: number;
    let pacePerDay: number | null = null;
    let ytdBefore = a.ytdPay;
    if (salary) {
      const rate = a.rate ?? 0;
      projectedHours = salary;
      accruedHours = salary * salaryShare;
      projectedGross = salary * rate;
      accruedGross = projectedGross * salaryShare;
      // Salaried people are paid their fixed hours every period, logged or not.
      ytdBefore = sameYearEarlier.length * salary * rate;
    } else {
      pacePerDay = paceWorkDays > 0 ? a.paceHours / paceWorkDays : 0;
      const rate = a.rate ?? (a.logged > 0 ? a.loggedPay / a.logged : 0);
      // No pace after someone leaves payroll: only the work days left before that date.
      const daysLeft = offOn ? workDays.filter((d) => d > asOf && d < offOn).length : workDaysLeft;
      const ahead = pacePerDay * daysLeft;
      accruedHours = a.logged;
      projectedHours = a.logged + ahead;
      accruedGross = a.loggedPay;
      projectedGross = a.loggedPay + ahead * rate;
    }
    if (!(projectedGross > 0) && !(a.logged > 0)) continue;
    people.push({
      key,
      name: a.name,
      rate: a.rate,
      salaried: salary != null,
      loggedHours: a.logged,
      accruedHours,
      projectedHours,
      accruedGross: round2(accruedGross),
      projectedGross: round2(projectedGross),
      pacePerDay,
    });
    accruedTax.push({ gross: accruedGross, ytdBefore });
    projectedTax.push({ gross: projectedGross, ytdBefore });
  }
  people.sort((x, y) => Number(y.salaried) - Number(x.salaried) || y.projectedGross - x.projectedGross);

  return {
    period,
    asOf,
    finished,
    workDaysLeft,
    workDaysTotal: workDays.length,
    people,
    accrued: employerTaxesOn(accruedTax),
    projected: employerTaxesOn(projectedTax),
  };
}

/** The whole period's forecast cost (salaries in full + hourly pace), for "forecast was" comparisons. */
export function estimateEmployerTaxes(
  data: HoursData,
  period: PayrollPeriod,
  periods: PayrollPeriod[],
): PayrollTaxEstimate {
  return forecastPayroll(data, period, periods).projected;
}

/**
 * Payroll the company owes but has not paid: every period that has started and has
 * no recorded regular Gusto run — wages EARNED so far (salaries by weekdays gone,
 * hourly logged hours) plus their employer taxes.
 */
export function accruedPayroll(
  data: HoursData,
  runs: PayrollRun[],
  periods: PayrollPeriod[],
): { periods: { period: PayrollPeriod; estimate: PayrollTaxEstimate }[]; gross: number; employerTaxes: number; total: number } {
  const today = todayISO();
  const open = periods
    .filter((p) => !p.pre && (p.start === '' || p.start <= today) && !runsForPeriod(runs, p).regular)
    .map((period) => ({ period, estimate: forecastPayroll(data, period, periods, today).accrued }))
    .filter((x) => x.estimate.gross > 0);
  const sum = (f: (e: PayrollTaxEstimate) => number) => Math.round(open.reduce((s, x) => s + f(x.estimate), 0) * 100) / 100;
  return { periods: open, gross: sum((e) => e.gross), employerTaxes: sum((e) => e.employerTaxes), total: sum((e) => e.totalCost) };
}

// ---------------------------------------------------------------------------
// Recorded payroll runs (payroll_runs table, admin-only)
// ---------------------------------------------------------------------------

/** One completed Gusto run as recorded for the Financials rollup. */
export interface PayrollRun {
  id: string;
  period_start: string;
  period_end: string;
  payday: string;
  gross_wages: number;
  total_withdrawn: number;
  receipt_id: string | null;
  /** regular = scheduled crew period; off_cycle = a correction / transition run. */
  kind: 'regular' | 'off_cycle';
  /** When the Chase withdrawal for this run posted (null = not yet). */
  bank_withdrawn_on: string | null;
  /** Non-wage money in the same withdrawal (expense reimbursements). Chase = total_withdrawn + this. */
  reimbursements: number;
}

/**
 * Every recorded run, newest payday first. One row per Gusto receipt
 * (2026-09-12): a period can hold its regular run AND any number of off-cycle
 * corrections, so this is a list, not a map keyed by period_end — that map
 * let Ben's one-person correction pose as the whole crew's run. Empty on any
 * error.
 */
export async function fetchPayrollRuns(): Promise<PayrollRun[]> {
  try {
    const { data, error } = await supabase
      .from('payroll_runs')
      .select('id, period_start, period_end, payday, gross_wages, total_withdrawn, receipt_id, kind, bank_withdrawn_on, reimbursements')
      .eq('company', COMPANY)
      .order('payday', { ascending: false });
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((row) => ({
      id: row.id as string,
      period_start: row.period_start as string,
      period_end: row.period_end as string,
      payday: row.payday as string,
      gross_wages: Number(row.gross_wages) || 0,
      total_withdrawn: Number(row.total_withdrawn) || 0,
      bank_withdrawn_on: (row.bank_withdrawn_on as string | null) ?? null,
      reimbursements: Number(row.reimbursements) || 0,
      receipt_id: (row.receipt_id as string | null) ?? null,
      kind: row.kind === 'off_cycle' ? 'off_cycle' : 'regular',
    }));
  } catch {
    return [];
  }
}

export interface PeriodRuns {
  /**
   * The crew-wide run for the period — the regular run whose period_end
   * falls inside it (the 08/18–08/28 transition run belongs to the app's
   * Aug 18–31 period even though it closed early). Newest period_end wins
   * if there is somehow more than one.
   */
  regular: PayrollRun | undefined;
  /** Corrections / one-person runs whose period_end falls inside the period. */
  offCycle: PayrollRun[];
}

/** Split the recorded runs into what belongs to one Hours-tab period. */
export function runsForPeriod(runs: PayrollRun[], period: PayrollPeriod): PeriodRuns {
  if (period.pre) return { regular: undefined, offCycle: [] };
  const inPeriod = runs.filter((r) => r.period_end >= period.start && r.period_end <= period.end);
  const regulars = inPeriod
    .filter((r) => r.kind === 'regular')
    .sort((a, b) => b.period_end.localeCompare(a.period_end));
  return {
    regular: regulars[0],
    offCycle: inPeriod.filter((r) => r.kind === 'off_cycle'),
  };
}

export type RecordRunResult = { ok: true } | { ok: false; message: string };

/** Postgres unique_violation, surfaced by PostgREST as the error code. */
const UNIQUE_VIOLATION = '23505';

/**
 * Record (or correct) a completed payroll run. Pass `id` to edit a run the
 * screen already shows; otherwise the row is upserted on
 * (company, period_end, receipt_id) — one row per Gusto receipt — so
 * re-saving the same receipt fixes a typo instead of erroring, and a second
 * run for the same period (an off-cycle correction) gets its own row instead
 * of overwriting the first.
 *
 * A REGULAR run advances `company_settings.payroll_through` (forward only) so
 * the accrual estimate in lib/financials.ts and the cash position stop
 * counting the period's wages as unpaid. An off-cycle run never moves it: it
 * paid one person, not the crew. Admin-only via RLS.
 */
export async function recordPayrollRun(params: {
  /** Existing payroll_runs.id when editing; omit to record a new run. */
  id?: string;
  periodStart: string;
  periodEnd: string;
  payday: string;
  grossWages: number;
  totalWithdrawn: number;
  receiptId: string | null;
  /** Defaults to regular; off-cycle corrections never advance "paid through". */
  kind?: 'regular' | 'off_cycle';
}): Promise<RecordRunResult> {
  try {
    const kind = params.kind ?? 'regular';
    const row = {
      company: COMPANY,
      period_start: params.periodStart,
      period_end: params.periodEnd,
      payday: params.payday,
      gross_wages: params.grossWages,
      total_withdrawn: params.totalWithdrawn,
      receipt_id: params.receiptId,
      kind,
    };
    const { error } = params.id
      ? await supabase.from('payroll_runs').update(row).eq('id', params.id).eq('company', COMPANY)
      : await supabase
          .from('payroll_runs')
          .upsert(row, { onConflict: 'company,period_end,receipt_id' });
    if (error) {
      return {
        ok: false,
        message:
          error.code === UNIQUE_VIOLATION
            ? 'A run with this receipt ID is already recorded for this period — edit that one instead.'
            : error.message,
      };
    }
    if (kind !== 'regular') return { ok: true };

    // Forward only: recording an OLD run must never rewind the marker.
    const { data: settings } = await supabase
      .from('company_settings')
      .select('payroll_through')
      .eq('company', COMPANY)
      .maybeSingle();
    const current = (settings?.payroll_through as string | null) ?? '';
    if (params.periodEnd > current) {
      // `updated_at` is deliberately NOT touched (fixed 2026-09-12): the
      // Financials screen reads it as the moment the bank balance was
      // anchored, and every ledger row created after it auto-adjusts the
      // displayed balance. Stamping it here silently re-anchored the balance
      // without a new figure, dropping every bank transaction booked between
      // the last real anchor and this run from the adjustment. Only
      // saveBankBalance (lib/cashPosition.ts) may move it.
      const { error: settingsError } = await supabase
        .from('company_settings')
        .update({ payroll_through: params.periodEnd })
        .eq('company', COMPANY);
      if (settingsError) {
        return {
          ok: false,
          message: `Run saved, but payroll_through could not be advanced: ${settingsError.message}`,
        };
      }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not record the run.' };
  }
}
