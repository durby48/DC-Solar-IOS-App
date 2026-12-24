/**
 * Pipeline tab data helpers — the full project breakdown. Everything here is
 * bulk-fetched (one query per table for the whole company) and grouped
 * client-side so the list renders without a per-job request fan-out. All
 * fetches degrade gracefully: money returns null (hide the row), hours and
 * next-dates return empty maps.
 */

import { fetchArtworkUrls } from '@/lib/artwork';
import { fetchJobs, type FetchStatus } from '@/lib/data';
import { todayISO } from '@/lib/dates';
import { fetchForecastModel, type ForecastModel } from '@/lib/forecast';
import { loadedLaborCost } from '@/lib/laborCost';
import { type Job } from '@/lib/types';
import { isCompanyJob, stageOrDefault, type Stage } from '@/lib/stages';
import { allRows } from '@/lib/allRows';
import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';

/** A job's next upcoming scheduled work day. */
export interface NextDate {
  work_date: string; // YYYY-MM-DD
  start_time: string | null; // HH:MM:SS, null = time TBD
}

/** Per-job money summary from finance_entries (admin-only table). */
export interface JobMoney {
  /** Most recent estimate amount, or null when there is none. */
  estimate: number | null;
  /**
   * How many estimates exist on this job. `estimate` shows only the newest,
   * so anything above 1 means older revisions are deliberately not counted —
   * the UI says so, because otherwise deleting an old one looks like a bug.
   */
  estimateCount: number;
  invoiced: number;
  paid: number;
  /** Job-tagged expense entries — needed for the per-card profit %. */
  expenses: number;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Sort jobs for the pipeline: job_number descending (newest project — e.g.
 * DC-26018 — first, scroll down to DC-26001), then jobs without a number
 * last, newest created_at first.
 */
export function sortPipelineJobs(jobs: Job[]): Job[] {
  const createdAt = (j: Job) =>
    (j as unknown as { created_at?: string | null }).created_at ?? '';
  return [...jobs].sort((a, b) => {
    if (a.job_number && b.job_number) return b.job_number.localeCompare(a.job_number);
    if (a.job_number) return -1;
    if (b.job_number) return 1;
    return createdAt(b).localeCompare(createdAt(a));
  });
}

/**
 * All company jobs in pipeline order, carrying `fetchJobs`'s status through
 * unchanged: `ok` + an empty array is a company with no projects yet,
 * `unavailable` is a screen that should say it couldn't load.
 */
export async function fetchPipelineJobs(): Promise<{ jobs: Job[]; status: FetchStatus }> {
  const { jobs, status } = await fetchJobs();
  return { jobs: sortPipelineJobs(jobs), status };
}

/**
 * Everything `components/PipelineBoard` needs, in one call (2026-09-12).
 *
 * The Pipeline tab assembles these six reads itself; the CRM workspace's
 * Jobs lens renders the same board and wants the same bundle without
 * re-deriving the recipe. `admin` gates the finance and labor reads — RLS
 * would refuse them for a crew member anyway, this just skips the round
 * trips. Each piece degrades on its own, exactly as on the tab.
 */
export interface JobsBoardData {
  jobs: Job[];
  status: FetchStatus;
  nextDates: Map<string, NextDate>;
  artUrls: Map<string, string>;
  model: ForecastModel | null;
  money: Map<string, JobMoney> | null;
  labor: Map<string, JobLaborHours> | null;
}

export async function fetchJobsBoardData(options: { admin: boolean }): Promise<JobsBoardData> {
  const [{ jobs, status }, nextDates, artUrls, model, financeRows, labor] = await Promise.all([
    fetchPipelineJobs(),
    fetchNextDates(),
    fetchArtworkUrls(),
    fetchForecastModel(),
    options.admin ? fetchFinanceEntries() : Promise.resolve(null),
    options.admin ? fetchLaborHoursByJob() : Promise.resolve(null),
  ]);
  return {
    jobs,
    status,
    nextDates,
    artUrls,
    model,
    money: financeRows ? moneyByJobFromEntries(financeRows) : null,
    labor,
  };
}

/**
 * Next upcoming scheduled day per job, from one bulk job_schedule_dates
 * query. Empty map on error.
 */
export async function fetchNextDates(): Promise<Map<string, NextDate>> {
  const today = todayISO();
  const map = new Map<string, NextDate>();

  try {
    const { data, error } = await supabase
      .from('job_schedule_dates')
      .select('job_id, work_date, start_time')
      .eq('company', COMPANY)
      .gte('work_date', today)
      .order('work_date', { ascending: true })
      .order('start_time', { ascending: true });
    if (error || !data) return map;
    for (const row of data as {
      job_id: string;
      work_date: string;
      start_time: string | null;
    }[]) {
      if (!map.has(row.job_id)) {
        map.set(row.job_id, { work_date: row.work_date, start_time: row.start_time });
      }
    }
    return map;
  } catch {
    return map;
  }
}

/** One finance_entries row (includes null-job_id company overhead rows). */
export interface FinanceRow {
  job_id: string | null;
  type: string;
  amount: unknown;
  occurred_on: string | null;
  /** Tie-breaker when two estimates share an occurred_on. */
  created_at?: string | null;
  /** 'void' = cancelled; fetchFinanceEntries never returns one, the folds skip it anyway. */
  status?: string | null;
}

/**
 * Is estimate `a` newer than `b`?
 *
 * Estimates are compared by `occurred_on` and, when those tie, by
 * `created_at`. Without the second key the winner was simply whichever row
 * the database happened to return last — and nothing orders that query — so
 * revising an estimate the same afternoon could flip the company total
 * between two refreshes with no data change at all. (Found 2026-08-06.)
 */
function isNewerEstimate(
  a: { when: string; created: string },
  b: { when: string; created: string },
): boolean {
  if (a.when !== b.when) return a.when > b.when;
  return a.created >= b.created;
}

/**
 * ALL of the company's finance_entries rows in ONE bulk fetch (admin-only
 * per RLS) — including rows with null job_id (company overhead). Feeds both
 * the per-card money rows and the company totals header. Returns null when
 * the query fails (non-admin / offline) so callers can hide money UI.
 */
export async function fetchFinanceEntries(): Promise<FinanceRow[] | null> {
  try {
    const { data, error } = await allRows(() =>
      supabase
        .from('finance_entries')
        .select('job_id, type, amount, occurred_on, created_at, status')
        .eq('company', COMPANY)
        .neq('status', 'void'),
    );
    if (error || !data) return null;
    return data as FinanceRow[];
  } catch {
    return null;
  }
}

/**
 * Money summary per job from prefetched finance rows. Est = most recent
 * estimate (by occurred_on), Inv/Paid = sums. Null-job_id rows are skipped —
 * they belong to the company, not any card.
 */
export function moneyByJobFromEntries(rows: FinanceRow[]): Map<string, JobMoney> {
  const map = new Map<string, JobMoney>();
  const estimateStamps = new Map<string, { when: string; created: string }>();
  for (const row of rows) {
    if (!row.job_id || row.status === 'void') continue;
    const entry = map.get(row.job_id) ??
      { estimate: null, estimateCount: 0, invoiced: 0, paid: 0, expenses: 0 };
    const amount = num(row.amount);
    switch (row.type) {
      case 'estimate': {
        entry.estimateCount += 1;
        const stamp = {
          when: row.occurred_on ?? '',
          created: String(row.created_at ?? ''),
        };
        const prev = estimateStamps.get(row.job_id);
        if (entry.estimate === null || !prev || isNewerEstimate(stamp, prev)) {
          entry.estimate = amount;
          estimateStamps.set(row.job_id, stamp);
        }
        break;
      }
      case 'invoice':
        entry.invoiced += amount;
        break;
      case 'payment':
        entry.paid += amount;
        break;
      case 'expense':
        entry.expenses += amount;
        break;
    }
    map.set(row.job_id, entry);
  }
  return map;
}

/**
 * What the customer still owes on one job: invoiced − paid. Floored at zero so
 * an over-payment on one job can't hide a balance on another — the same rule as
 * the Financials "Outstanding" tile (`outstandingReceivables`).
 */
export function balanceDue(money: Pick<JobMoney, 'invoiced' | 'paid'>): number {
  return Math.max(money.invoiced - money.paid, 0);
}

/**
 * What one job adds to its stage column's total. Pending Payment counts only
 * the money still owed, so partial payments come off (Devon, 2026-12-24).
 * Every other stage counts the job's full invoiced value.
 */
export function stageValue(stage: Stage, money: JobMoney): number {
  return stage === 'Pending Payment' ? balanceDue(money) : money.invoiced;
}

/**
 * The one-line money summary on the front of a project card. A Pending Payment
 * job leads with what is still due; everything else reads invoiced · paid.
 */
export function cardMoneyLine(
  stage: Stage,
  money: JobMoney,
  format: (amount: number) => string,
): string {
  if (stage !== 'Pending Payment' || money.invoiced <= 0) {
    return `Inv ${format(money.invoiced)} · Paid ${format(money.paid)}`;
  }
  const due = `Due ${format(balanceDue(money))}`;
  return money.paid > 0
    ? `${due} · Paid ${format(money.paid)} of ${format(money.invoiced)}`
    : due;
}

/**
 * Stages where the contract is signed but the job hasn't been invoiced yet —
 * their invoice entries are really contract values, shown under "Contracted".
 * Only Pending Payment jobs count as truly invoiced.
 */
export const CONTRACTED_STAGES: readonly Stage[] = [
  'Pending Removal',
  'Pending Reinstall',
  'Pending Install',
  'Pending Permit',
];

/** Company-wide totals for the Pipeline header (admin only). */
export interface CompanyTotals {
  /** Sum of each job's current (most recent) estimate + null-job estimates. */
  estimates: number;
  /** How many estimate rows exist in total, newest-per-job or not. */
  estimateCount: number;
  /** How many jobs contribute an estimate to the figure above. */
  estimateJobs: number;
  /** Contract values (invoice entries) of jobs contracted but not yet invoiced. */
  contracted: number;
  /** Contract values (invoice entries) of Pending Payment jobs only. */
  invoiced: number;
  /**
   * Everything contracted this year: actively contracted + Pending Payment +
   * Complete jobs' invoice totals. A job stays in this figure for the whole
   * contract lifecycle instead of vanishing the day it is invoiced.
   */
  contractedYtd: number;
  /** Everything invoiced this year: Pending Payment + Complete jobs. */
  invoicedYtd: number;
  /** Sum of all payment entries. */
  paid: number;
  /**
   * Average per-job profit % across Complete jobs with payments:
   * (paid − expenses − labor) / paid × 100, averaged. Null when no
   * completed job has been paid.
   */
  avgProfitPct: number | null;
}

/**
 * Company-wide totals for the Pipeline header. Contracted/Invoiced bucket
 * each job's invoice entries by pipeline stage; Avg Profit averages per-job
 * profit % over Complete jobs only, where labor = the job's employee_hours
 * (hours × rate) plus completed time_entries (duration × the employee's
 * pay_rate, matched by email case-insensitively; unknown rates skipped),
 * loaded with the employer payroll-tax burden (fetchLaborHoursByJob).
 *
 * NOTE (audit 2026-09-12): the `*Ytd` figures and `paid` carry no date
 * window — they are all-time, bucketed by the job's CURRENT stage. Every row
 * is dated 2026 today so the label holds, but on 2027-01-01 these will keep
 * counting 2026 work; the drill-downs in app/ledger/[view].tsx share the same
 * all-time meaning, so a window has to be added to both together.
 * At most 4 queries; pass prefetched finance rows to reuse the per-card
 * fetch. Returns null on any fetch failure (non-admin / offline) so the
 * header hides.
 */
export async function fetchCompanyTotals(
  jobs: Job[],
  prefetched?: FinanceRow[] | null,
): Promise<CompanyTotals | null> {
  try {
    const rows = prefetched ?? (await fetchFinanceEntries());
    if (!rows) return null;

    // The Company container is overhead, not a project: it must never reach the
    // stage buckets or the profit average. It is skipped today only because it
    // happens to have no payments — one payment logged against it would quietly
    // corrupt Avg Profit. Exclude it explicitly instead of relying on that.
    const stageById = new Map<string, Stage>();
    for (const job of jobs) {
      if (isCompanyJob(job)) continue;
      stageById.set(
        job.id,
        stageOrDefault((job as unknown as { stage?: unknown }).stage, job.status),
      );
    }

    // Estimates: current (latest by occurred_on) per job; null-job estimate
    // entries each count individually. Invoices, payments, and expenses are
    // also accumulated per job so stage buckets and per-job profit work.
    const latestByJob = new Map<string, { amount: number; when: string; created: string }>();
    let estimateCount = 0;
    let nullJobEstimates = 0;
    let paid = 0;
    const invoicedByJob = new Map<string, number>();
    const paidByJob = new Map<string, number>();
    const expensesByJob = new Map<string, number>();
    const bump = (map: Map<string, number>, key: string, amount: number) =>
      map.set(key, (map.get(key) ?? 0) + amount);
    for (const row of rows) {
      if (row.status === 'void') continue;
      const amount = num(row.amount);
      switch (row.type) {
        case 'estimate': {
          estimateCount += 1;
          if (row.job_id) {
            const stamp = {
              amount,
              when: row.occurred_on ?? '',
              created: String(row.created_at ?? ''),
            };
            const prev = latestByJob.get(row.job_id);
            if (!prev || isNewerEstimate(stamp, prev)) latestByJob.set(row.job_id, stamp);
          } else {
            nullJobEstimates += amount;
          }
          break;
        }
        case 'invoice':
          if (row.job_id) bump(invoicedByJob, row.job_id, amount);
          break;
        case 'payment':
          paid += amount;
          if (row.job_id) bump(paidByJob, row.job_id, amount);
          break;
        case 'expense':
          if (row.job_id) bump(expensesByJob, row.job_id, amount);
          break;
      }
    }
    let estimates = nullJobEstimates;
    for (const { amount } of latestByJob.values()) estimates += amount;

    // Contracted vs Invoiced: bucket each job's invoice total by stage.
    let contracted = 0;
    let invoiced = 0;
    let completedInvoiced = 0;
    for (const [jobId, amount] of invoicedByJob) {
      const stage = stageById.get(jobId);
      if (stage === 'Pending Payment') invoiced += amount;
      else if (stage === 'Complete') completedInvoiced += amount;
      else if (stage && CONTRACTED_STAGES.includes(stage)) contracted += amount;
    }
    const invoicedYtd = invoiced + completedInvoiced;
    const contractedYtd = contracted + invoicedYtd;

    const laborMap = await fetchLaborHoursByJob();
    if (!laborMap) return null;
    const laborByJob = new Map<string, number>();
    for (const [jobId, v] of laborMap) laborByJob.set(jobId, v.labor);

    // Avg Profit: mean of per-job profit % over Complete jobs that have
    // payments — (paid − expenses − labor) / paid per job.
    let pctSum = 0;
    let pctCount = 0;
    for (const [jobId, stage] of stageById) {
      if (stage !== 'Complete') continue;
      const jobPaid = paidByJob.get(jobId) ?? 0;
      if (jobPaid <= 0) continue;
      const jobCosts = (expensesByJob.get(jobId) ?? 0) + (laborByJob.get(jobId) ?? 0);
      pctSum += ((jobPaid - jobCosts) / jobPaid) * 100;
      pctCount += 1;
    }
    const avgProfitPct = pctCount > 0 ? pctSum / pctCount : null;

    return {
      estimates,
      estimateCount,
      estimateJobs: latestByJob.size,
      contracted,
      invoiced,
      contractedYtd,
      invoicedYtd,
      paid,
      avgProfitPct,
    };
  } catch {
    return null;
  }
}

/** Per-job worked hours + fully-loaded labor cost (see lib/laborCost.ts). */
export interface JobLaborHours {
  hours: number;
  /** Gross wages × the employer payroll-tax burden — what the job really cost. */
  labor: number;
}

/**
 * Hours + labor dollars per job from employee_hours rows (hours × their
 * stored rate) plus completed time_entries (duration × the employee's
 * roster pay_rate; unknown rates count toward hours but not labor).
 * Null on any fetch failure (non-admin / offline). Three queries.
 *
 * 2026-09-12: labor is now LOADED (× EMPLOYER_COST_MULTIPLIER), matching the
 * job detail page (lib/data.ts) and the company headline, which subtracts
 * actual payroll withdrawals. Until now every pipeline-card profit %, the
 * per-job P&L sheet and Avg Profit priced labor at gross wages only, so each
 * job looked 10.6% of its wages more profitable than the bank says it was.
 */
export async function fetchLaborHoursByJob(): Promise<Map<string, JobLaborHours> | null> {
  try {
    const [hoursRes, timeRes, employeesRes] = await Promise.all([
      supabase.from('employee_hours').select('job_id, hours, rate').eq('company', COMPANY),
      supabase
        .from('time_entries')
        .select('job_id, employee, clock_in, clock_out')
        .eq('company', COMPANY),
      supabase.from('employees').select('email, pay_rate').eq('is_test', false),
    ]);
    if (hoursRes.error || timeRes.error || employeesRes.error) return null;

    const map = new Map<string, JobLaborHours>();
    const bumpJob = (jobId: string, hours: number, labor: number) => {
      const entry = map.get(jobId) ?? { hours: 0, labor: 0 };
      entry.hours += hours;
      entry.labor += labor;
      map.set(jobId, entry);
    };

    for (const row of (hoursRes.data ?? []) as {
      job_id: string | null;
      hours: unknown;
      rate: unknown;
    }[]) {
      if (row.job_id) bumpJob(row.job_id, num(row.hours), num(row.hours) * num(row.rate));
    }

    const rateByEmail = new Map<string, number>();
    for (const row of (employeesRes.data ?? []) as { email: string | null; pay_rate: unknown }[]) {
      if (row.email && row.pay_rate != null) {
        rateByEmail.set(row.email.toLowerCase(), num(row.pay_rate));
      }
    }
    for (const row of (timeRes.data ?? []) as {
      job_id: string | null;
      employee: string | null;
      clock_in: string | null;
      clock_out: string | null;
    }[]) {
      if (!row.job_id || !row.clock_in || !row.clock_out) continue; // only completed entries
      const ms = new Date(row.clock_out).getTime() - new Date(row.clock_in).getTime();
      if (!Number.isFinite(ms) || ms <= 0) continue;
      const hours = ms / 3_600_000;
      const rate = row.employee ? rateByEmail.get(row.employee.toLowerCase()) : undefined;
      bumpJob(row.job_id, hours, rate != null ? hours * rate : 0);
    }
    // Gross → loaded, once per job (the multiplier is linear, so applying it
    // after summing equals applying it per row).
    for (const entry of map.values()) entry.labor = loadedLaborCost(entry.labor);
    return map;
  } catch {
    return null;
  }
}

/**
 * The signed-in (non-admin) user's own hours per job: their employee_hours
 * rows (matched by display_name) plus their completed time_entries (matched
 * by email), summed by job_id. Each source degrades to zero on error.
 */
export async function fetchMyHoursByJob(params: {
  email: string;
  displayName: string | null;
}): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  const add = (jobId: string | null, hours: number) => {
    if (!jobId || !(hours > 0)) return;
    totals.set(jobId, (totals.get(jobId) ?? 0) + hours);
  };

  if (params.displayName) {
    try {
      const { data, error } = await supabase
        .from('employee_hours')
        .select('job_id, hours')
        .eq('company', COMPANY)
        .eq('employee', params.displayName);
      if (!error && data) {
        for (const row of data as { job_id: string | null; hours: unknown }[]) {
          add(row.job_id, num(row.hours));
        }
      }
    } catch {
      // ignore — hours row simply omits this source
    }
  }

  try {
    const { data, error } = await supabase
      .from('time_entries')
      .select('job_id, clock_in, clock_out')
      .eq('company', COMPANY)
      .eq('employee', params.email);
    if (!error && data) {
      for (const row of data as {
        job_id: string | null;
        clock_in: string | null;
        clock_out: string | null;
      }[]) {
        if (!row.clock_in || !row.clock_out) continue; // only completed entries
        const ms = new Date(row.clock_out).getTime() - new Date(row.clock_in).getTime();
        if (!Number.isFinite(ms) || ms <= 0) continue;
        add(row.job_id, ms / 3_600_000);
      }
    }
  } catch {
    // ignore — hours row simply omits this source
  }

  return totals;
}
