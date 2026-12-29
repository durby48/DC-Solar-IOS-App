/**
 * CRM data layer — the customer record, not the contact book.
 *
 * `more/customers.tsx` could tell you a name and three tappable links. This
 * module is what a customer DETAIL screen needs: their jobs, their money,
 * their paperwork, their notes, whether they have a portal login, and whether
 * anyone has texted us back.
 *
 * HOUSE RULES FOLLOWED HERE
 *
 * - Nothing throws. Reads return `{status:'ok'|'unavailable'}` or an empty
 *   collection; writes return `{ok:true} | {ok:false, message}`. RLS denials,
 *   a missing table and a dead network all look the same to a screen, and
 *   none of them may crash it.
 * - Money is guarded by RLS, never by `isAdmin`. `crm_customer_summary` is a
 *   SECURITY DEFINER function with the admin check inside its first CTE, so a
 *   viewer gets ZERO ROWS rather than an error — which is why
 *   `fetchCustomerSummaries` returns an empty Map for them instead of
 *   reporting a failure.
 * - Signed URLs are batched (`createSignedUrls`), the way `lib/artwork.ts`
 *   does it. A CRM list is the first screen in the app that renders dozens of
 *   avatars at once; one request per avatar was already the app's worst N+1.
 *
 * DEPENDENCY DIRECTION. `lib/jobs.ts` imports CUSTOMER_COLUMNS and
 * `createCustomerRow` from here, so this module must NOT statically import
 * `lib/jobs.ts` back — Metro warns on every load about the require cycle, and
 * a cycle is one refactor away from a genuinely uninitialised value.
 * `convertLeadToCustomer` therefore reaches for `createJob` with a lazy
 * `import()` at the moment it needs it, the same trick `lib/documents.ts` uses
 * for `expo-print`. Keep the arrow pointing one way.
 */

import { type DocumentMeta } from '@/lib/documents';
import { serviceFromSource } from '@/lib/crmTags';
import { phoneKey, streetKey } from '@/lib/customerMatch';
import { statusForStage } from '@/lib/stages';
import { supabase } from '@/lib/supabase';
import { type Customer } from '@/lib/types';

const COMPANY = 'dc-solar';
const PHOTO_BUCKET = 'job-photos';
/** Where the Gemini edge function parks each job's cartoon of the house. */
const ART_BUCKET = 'property-art';
const SIGNED_URL_TTL = 3600;
/**
 * Anything interpolated into a PostgREST `or=` / `in.()` filter is checked
 * against this first — a comma or a dot inside an id changes what the filter
 * MEANS, not just what it matches.
 */
const UUID_RE = /^[0-9a-fA-F-]{36}$/;

/**
 * THE customer column list. Before 2026-08-22 this was written out by hand in
 * three places (`lib/customers.ts`, `lib/jobs.ts`, `lib/data.ts`) and leaving
 * `photo_path` out of one of them is exactly why avatars rendered on the
 * pipeline but not on the Customers tab. Import it; never retype it.
 *
 * Safe inside a PostgREST embed too: `select('*, customers(' + CUSTOMER_COLUMNS + ')')`.
 */
export const CUSTOMER_COLUMNS =
  'id, name, phone, phone_e164, email, address, notes, company, photo_path, archived_at, sms_opt_out_at, possible_duplicate_of, plan_tier, plan_price_cents, contract_ends_on, lat, lng, geocode_status, last_hail_at, last_hail_size, last_hail_miles, is_commercial, panel_count, contact_type, business_name, tag_type, tag_service';

export type MutationResult = { ok: true } | { ok: false; message: string };

export interface CustomerInput {
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  /**
   * SMS opt-in evidence carried over from a lead at conversion (Phase 9).
   * Optional and only ever set from a lead that recorded it — never from a
   * form field, never inferred.
   */
  sms_opt_in_at?: string | null;
  sms_opt_in_source?: string | null;
  /** They replied STOP as a lead (2026-12-29): the customer starts opted out. */
  sms_opt_out_at?: string | null;
  /** The service tag carried over from a lead at conversion (2026-12-28). */
  tag_service?: string | null;
}

// ---------------------------------------------------------------------------
// Error text
// ---------------------------------------------------------------------------

/**
 * Turn a PostgREST error into something Devon can act on.
 *
 * 23505 matters most: the base `customers` table carries a unique index on
 * `(company, lower(name))`, and an ARCHIVED customer still occupies its name.
 * "duplicate key value violates unique constraint" tells nobody that the fix
 * is to flip the Archived filter on.
 */
function crmError(
  error: { code?: string; message?: string } | null,
  fallback: string,
  options?: { name?: string; denied?: string },
): string {
  if (!error) return fallback;
  const raw = error.message ?? '';
  if (error.code === '23505' || /duplicate key|unique constraint/i.test(raw)) {
    const who = options?.name?.trim();
    return who
      ? `A customer named ${who} already exists (it may be archived — check the Archived filter).`
      : 'A customer with that name already exists (it may be archived — check the Archived filter).';
  }
  if (error.code === '42501' || /row-level security|policy|permission denied/i.test(raw)) {
    return options?.denied ?? 'Only owners and operators can change customers.';
  }
  return raw || fallback;
}

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

export type CrmCustomersResult =
  | { status: 'ok'; customers: Customer[] }
  | { status: 'unavailable' };

/**
 * Every customer, A→Z. Archived rows are hidden unless asked for — the
 * partial index `customers_active_name_idx` is built for exactly this query.
 */
/** A networking partner rather than a customer (2026-12-09). */
export function isReferralContact(c: { contact_type?: string | null } | null | undefined): boolean {
  return c?.contact_type === 'referral_network';
}

export async function fetchCrmCustomers(options?: {
  includeArchived?: boolean;
}): Promise<CrmCustomersResult> {
  try {
    let query = supabase
      .from('customers')
      .select(CUSTOMER_COLUMNS)
      .eq('company', COMPANY)
      .order('name', { ascending: true });
    if (!options?.includeArchived) query = query.is('archived_at', null);
    const { data, error } = await query;
    if (error) return { status: 'unavailable' };
    return { status: 'ok', customers: (data ?? []) as unknown as Customer[] };
  } catch {
    return { status: 'unavailable' };
  }
}

/** One customer by id, archived or not. Null when missing or unreadable. */
export async function fetchCustomerById(id: string): Promise<Customer | null> {
  try {
    const { data, error } = await supabase
      .from('customers')
      .select(CUSTOMER_COLUMNS)
      .eq('company', COMPANY)
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    return data as unknown as Customer;
  } catch {
    return null;
  }
}

/**
 * `leads.converted_customer_id` (2026-12-13). Null when unset, or on a
 * database without that column yet (the error is swallowed on purpose).
 */
async function linkedCustomerIdForLead(leadId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from('leads')
      .select('converted_customer_id')
      .eq('company', COMPANY)
      .eq('id', leadId)
      .maybeSingle();
    if (error) return null;
    return (data as { converted_customer_id?: string | null } | null)?.converted_customer_id ?? null;
  } catch {
    return null;
  }
}

/**
 * The customer id a lead was converted / booked into, cheaply: the explicit
 * link first, then its job's customer. No phone/email guessing — the CRM
 * workspace uses this to open the customer's thread for a converted lead.
 */
export async function customerIdForLead(lead: {
  id: string;
  converted_job_id: string | null;
}): Promise<string | null> {
  const linked = await linkedCustomerIdForLead(lead.id);
  if (linked) return linked;
  if (!lead.converted_job_id) return null;
  try {
    const { data } = await supabase
      .from('jobs')
      .select('customer_id')
      .eq('company', COMPANY)
      .eq('id', lead.converted_job_id)
      .maybeSingle();
    return (data as { customer_id?: string | null } | null)?.customer_id ?? null;
  } catch {
    return null;
  }
}

/**
 * The customer a converted lead became (2026-09-12, lead → job cross-link).
 *
 * `leads` carries `converted_job_id` but no customer pointer, so the link is
 * indirect: the job's `customer_id` when the conversion created a project,
 * otherwise the un-archived customer whose E.164 phone or email matches the
 * lead's. Null when nothing matches — the caller shows nothing rather than a
 * guess. Member-readable on both tables, so this works for the whole crew.
 */
export async function findCustomerForLead(lead: {
  id?: string;
  converted_job_id: string | null;
  phone: string | null;
  email: string | null;
}): Promise<Customer | null> {
  try {
    if (lead.id) {
      const linked = await linkedCustomerIdForLead(lead.id);
      if (linked) {
        const byLink = await fetchCustomerById(linked);
        if (byLink) return byLink;
      }
    }
    if (lead.converted_job_id) {
      const { data: job } = await supabase
        .from('jobs')
        .select('customer_id')
        .eq('company', COMPANY)
        .eq('id', lead.converted_job_id)
        .maybeSingle();
      const customerId = (job as { customer_id?: string | null } | null)?.customer_id ?? null;
      if (customerId) {
        const byJob = await fetchCustomerById(customerId);
        if (byJob) return byJob;
      }
    }
    const digits = (lead.phone ?? '').replace(/[^0-9]/g, '');
    const e164 =
      digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : null;
    const email = lead.email?.trim().toLowerCase() ?? '';
    if (!e164 && !email) return null;
    let query = supabase.from('customers').select(CUSTOMER_COLUMNS).eq('company', COMPANY).is('archived_at', null);
    query = e164 && email ? query.or(`phone_e164.eq.${e164},email.ilike.${email}`) : e164 ? query.eq('phone_e164', e164) : query.ilike('email', email);
    const { data, error } = await query.limit(1);
    if (error || !data || data.length === 0) return null;
    return data[0] as unknown as Customer;
  } catch {
    return null;
  }
}

/** Admin: add a customer. */
export async function addCustomer(input: CustomerInput): Promise<MutationResult> {
  try {
    const { error } = await supabase.from('customers').insert({
      company: COMPANY,
      name: input.name,
      email: input.email,
      phone: input.phone,
      address: input.address,
      notes: input.notes,
    });
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not add the customer.', {
          name: input.name,
          denied: 'Only owners and operators can add customers.',
        }),
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not add the customer.' };
  }
}

export type CreateCustomerRowResult =
  | { ok: true; customer: Customer }
  | { ok: false; message: string };

/** Admin: add a customer and hand back the created row (for auto-select). */
export async function createCustomerRow(input: CustomerInput): Promise<CreateCustomerRowResult> {
  try {
    const { data, error } = await supabase
      .from('customers')
      .insert({
        company: COMPANY,
        name: input.name,
        email: input.email,
        phone: input.phone,
        address: input.address,
        notes: input.notes,
        ...(input.sms_opt_in_at ? { sms_opt_in_at: input.sms_opt_in_at } : {}),
        ...(input.sms_opt_in_source ? { sms_opt_in_source: input.sms_opt_in_source } : {}),
        ...(input.sms_opt_out_at ? { sms_opt_out_at: input.sms_opt_out_at } : {}),
        ...(input.tag_service != null ? { tag_service: input.tag_service } : {}),
      })
      .select(CUSTOMER_COLUMNS)
      .single();
    if (error || !data) {
      return {
        ok: false,
        message: crmError(error, 'Could not add the customer.', {
          name: input.name,
          denied: 'Only owners and operators can add customers.',
        }),
      };
    }
    return { ok: true, customer: data as unknown as Customer };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not add the customer.' };
  }
}

/** Admin: update an existing customer. */
export async function updateCustomer(
  id: string,
  input: CustomerInput,
): Promise<MutationResult> {
  try {
    const { error } = await supabase
      .from('customers')
      .update({
        name: input.name,
        email: input.email,
        phone: input.phone,
        address: input.address,
        notes: input.notes,
      })
      .eq('id', id)
      .eq('company', COMPANY);
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not save the change.', {
          name: input.name,
          denied: 'Only owners and operators can edit customers.',
        }),
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not save the change.' };
  }
}

/**
 * Admin: soft-hide a customer. There is no DELETE policy on `customers` and
 * there should never be one — jobs, invoices and payments point at these rows
 * and money that loses its counterparty is worse than a cluttered list.
 */
export async function archiveCustomer(id: string): Promise<MutationResult> {
  try {
    const { data, error } = await supabase
      .from('customers')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', id)
      .eq('company', COMPANY)
      .select('id');
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not archive the customer.', {
          denied: 'Only owners and operators can archive customers.',
        }),
      };
    }
    if (!data || data.length === 0) {
      return { ok: false, message: 'Only owners and operators can archive customers.' };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not archive the customer.',
    };
  }
}

/**
 * Admin: bring an archived customer back.
 *
 * This can fail with 23505 even though nothing is being inserted: if somebody
 * re-typed the customer while they were archived, restoring puts two rows with
 * the same `(company, lower(name))` back in play. The message says so.
 */
export type DeleteCustomerResult =
  | { ok: true; name: string }
  /** `history` set: the customer has jobs / money / a portal login — archive instead. */
  | { ok: false; message: string; history?: string };

/**
 * Permanently delete a customer through `delete_customer()` (migration
 * 2026-09-13_delete_customer_rpc.sql). Only a customer with NO jobs, payments,
 * logged hours, portal login or documents can go; anything else comes back
 * with `history` ("12 jobs, 25 payments and invoices") and the caller offers
 * Archive, which hides the customer but keeps the books intact. Notes and
 * tasks go with the customer; texts and filed contacts stay, unlinked.
 */
export async function deleteCustomer(id: string): Promise<DeleteCustomerResult> {
  try {
    const { data, error } = await supabase.rpc('delete_customer', { p_customer_id: id });
    if (error) {
      const match = /has_history:(.*)$/.exec(error.message ?? '');
      if (match) {
        const history = match[1].trim();
        return {
          ok: false,
          history,
          message: `This customer has ${history}, so it can't be deleted — that would detach real jobs and money from the books. Archive hides it everywhere instead.`,
        };
      }
      return { ok: false, message: error.message || 'Could not delete the customer.' };
    }
    return { ok: true, name: typeof data === 'string' ? data : 'Customer' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not delete the customer.' };
  }
}

export async function unarchiveCustomer(id: string, name?: string): Promise<MutationResult> {
  try {
    const { data, error } = await supabase
      .from('customers')
      .update({ archived_at: null })
      .eq('id', id)
      .eq('company', COMPANY)
      .select('id');
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not restore the customer.', {
          name,
          denied: 'Only owners and operators can restore customers.',
        }),
      };
    }
    if (!data || data.length === 0) {
      return { ok: false, message: 'Only owners and operators can restore customers.' };
    }
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not restore the customer.',
    };
  }
}

export interface MergeCounts {
  jobs: number;
  finance_entries: number;
  customer_documents: number;
  customer_notes: number;
  customer_accounts: number;
}

export type MergeResult =
  | { ok: true; moved: MergeCounts }
  | { ok: false; message: string };

/**
 * Admin: the same person entered twice. Repoints every child row onto
 * `keepId` and archives the loser, in ONE transaction inside
 * `crm_merge_customers` — doing it table by table from the client would leave
 * a customer half-merged the first time the network dropped.
 */
export async function mergeCustomers(keepId: string, mergeId: string): Promise<MergeResult> {
  try {
    const { data, error } = await supabase.rpc('crm_merge_customers', {
      keep_id: keepId,
      merge_id: mergeId,
    });
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not merge those customers.', {
          denied: 'Only owners and operators can merge customers.',
        }),
      };
    }
    const result = (data ?? {}) as { merged?: boolean; reason?: string } & Partial<MergeCounts>;
    if (!result.merged) {
      return { ok: false, message: result.reason ?? 'Nothing was merged.' };
    }
    return {
      ok: true,
      moved: {
        jobs: Number(result.jobs ?? 0),
        finance_entries: Number(result.finance_entries ?? 0),
        customer_documents: Number(result.customer_documents ?? 0),
        customer_notes: Number(result.customer_notes ?? 0),
        customer_accounts: Number(result.customer_accounts ?? 0),
      },
    };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : 'Could not merge those customers.',
    };
  }
}

// ---------------------------------------------------------------------------
// Avatars — one signed-URL request for the whole list
// ---------------------------------------------------------------------------

/**
 * Signed avatar URLs keyed by customer id, in ONE request for the whole list.
 * Pass the result into `<CustomerAvatar url={…}>` so the component skips its
 * own per-instance signing.
 */
export async function fetchCustomerAvatarUrls(
  customers: { id: string; photo_path?: string | null }[],
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  try {
    const withPhotos = customers.filter(
      (c): c is { id: string; photo_path: string } =>
        typeof c.photo_path === 'string' && c.photo_path.length > 0,
    );
    if (withPhotos.length === 0) return urls;

    const { data, error } = await supabase.storage
      .from(PHOTO_BUCKET)
      .createSignedUrls(
        withPhotos.map((c) => c.photo_path),
        SIGNED_URL_TTL,
      );
    if (error || !data) return urls;

    data.forEach((entry, index) => {
      const signed = (entry as { signedUrl?: string | null }).signedUrl;
      const customer = withPhotos[index];
      if (signed && customer) urls.set(customer.id, signed);
    });
  } catch {
    // Fall through with whatever we managed to sign — initials are a fine
    // fallback and a missing avatar must never break the list.
  }
  return urls;
}

/**
 * The house, when there is no face: signed `property-art` URLs keyed by
 * CUSTOMER id, for customers with no `photo_path` of their own.
 *
 * Most customers will never have a contact photo — nobody stops to take one
 * — but almost every one of them has a job, and every job gets a cartoon of
 * its actual property drawn by the `property-art` edge function. That picture
 * is a far better row-glance than two grey initials, so it becomes the
 * avatar's fallback.
 *
 * THREE ROUND TRIPS FOR THE WHOLE LIST, NEVER ONE PER ROW: `jobs` (id →
 * customer), `job_artwork` (the ready rows for those jobs), then ONE
 * `createSignedUrls`. Same shape as `fetchArtworkUrls` in `lib/artwork.ts`,
 * which does the job→art half of this for the pipeline.
 *
 * A customer with several jobs gets their NEWEST ready artwork — that is the
 * property they are currently having worked on.
 *
 * Never throws. An empty Map means "draw initials", which is also what a
 * missing table, an RLS denial and a dead network mean.
 */
export async function fetchCustomerHouseArtUrls(
  customers: { id: string; photo_path?: string | null }[],
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  try {
    const needy = customers
      .filter((c) => !(typeof c.photo_path === 'string' && c.photo_path.length > 0))
      .map((c) => c.id)
      .filter((id) => UUID_RE.test(id));
    if (needy.length === 0) return urls;

    const { data: jobRows, error: jobsError } = await supabase
      .from('jobs')
      .select('id, customer_id')
      .eq('company', COMPANY)
      .in('customer_id', needy);
    if (jobsError || !jobRows || jobRows.length === 0) return urls;

    /** job id → customer id. */
    const ownerOf = new Map<string, string>();
    for (const row of jobRows as { id: string; customer_id: string | null }[]) {
      if (row.customer_id) ownerOf.set(row.id, row.customer_id);
    }
    if (ownerOf.size === 0) return urls;

    const { data: artRows, error: artError } = await supabase
      .from('job_artwork')
      .select('job_id, art_path, updated_at, created_at')
      .eq('company', COMPANY)
      .eq('status', 'ready')
      .in('job_id', [...ownerOf.keys()]);
    if (artError || !artRows) return urls;

    const newest = new Map<string, { path: string; at: string }>();
    for (const row of artRows as {
      job_id: string;
      art_path: string | null;
      updated_at: string | null;
      created_at: string | null;
    }[]) {
      const customerId = ownerOf.get(row.job_id);
      const path = row.art_path;
      if (!customerId || !path) continue;
      // ISO timestamps compare correctly as strings.
      const at = row.updated_at ?? row.created_at ?? '';
      const held = newest.get(customerId);
      if (!held || at > held.at) newest.set(customerId, { path, at });
    }
    if (newest.size === 0) return urls;

    const picks = [...newest.entries()];
    const { data, error } = await supabase.storage
      .from(ART_BUCKET)
      .createSignedUrls(
        picks.map(([, art]) => art.path),
        SIGNED_URL_TTL,
      );
    if (error || !data) return urls;

    data.forEach((entry, index) => {
      const signed = (entry as { signedUrl?: string | null }).signedUrl;
      const pick = picks[index];
      if (signed && pick) urls.set(pick[0], signed);
    });
  } catch {
    // Fall through with whatever we managed to sign — initials are fine.
  }
  return urls;
}

// ---------------------------------------------------------------------------
// Money summaries
// ---------------------------------------------------------------------------

export interface CustomerSummary {
  customerId: string;
  invoiced: number;
  paid: number;
  balance: number;
  estimated: number;
  contracted: number;
  openJobs: number;
  totalJobs: number;
  lastActivityAt: string | null;
}

/**
 * Invoiced / paid / balance / job counts for a batch of customers.
 *
 * `crm_customer_summary` is SECURITY DEFINER with `is_company_admin` inside
 * its first CTE, so a viewer gets zero rows — NOT an error. An empty Map here
 * therefore means "you may not see money", and the caller simply renders the
 * list without the metric strip. Do not treat it as a failure.
 */
export async function fetchCustomerSummaries(
  ids: string[],
): Promise<Map<string, CustomerSummary>> {
  const map = new Map<string, CustomerSummary>();
  if (ids.length === 0) return map;
  try {
    const { data, error } = await supabase.rpc('crm_customer_summary', {
      customer_ids: ids,
    });
    if (error || !data) return map;
    for (const row of data as Record<string, unknown>[]) {
      const id = String(row.customer_id ?? '');
      if (!id) continue;
      map.set(id, {
        customerId: id,
        invoiced: Number(row.invoiced ?? 0),
        paid: Number(row.paid ?? 0),
        balance: Number(row.balance ?? 0),
        estimated: Number(row.estimated ?? 0),
        contracted: Number(row.contracted ?? 0),
        openJobs: Number(row.open_jobs ?? 0),
        totalJobs: Number(row.total_jobs ?? 0),
        lastActivityAt: (row.last_activity_at as string | null) ?? null,
      });
    }
  } catch {
    // Empty map = no money strip. Never a crash.
  }
  return map;
}

// ---------------------------------------------------------------------------
// Jobs for one customer
// ---------------------------------------------------------------------------

export interface CustomerJob {
  id: string;
  job_number: string | null;
  name: string;
  address: string | null;
  status: string | null;
  stage: string | null;
  scheduled_for: string | null;
  scheduled_end: string | null;
  completed_on: string | null;
  is_internal: boolean | null;
  created_at: string | null;
  /** 'Cleaning' / 'Inspection' mark a service visit (see `stagesForJob`). */
  job_type: string | null;
  /** Service visits: when the card was charged; null = Not paid. */
  service_paid_at: string | null;
}

/**
 * A customer's projects, newest job number first. `jobs` is member-readable,
 * so this works for the whole crew; an empty array covers both "no jobs" and
 * "could not read", which is the right answer for a list either way.
 */
export async function fetchCustomerJobs(customerId: string): Promise<CustomerJob[]> {
  try {
    const { data, error } = await supabase
      .from('jobs')
      .select(
        'id, job_number, name, address, status, stage, scheduled_for, scheduled_end, completed_on, is_internal, created_at, job_type, service_paid_at',
      )
      .eq('company', COMPANY)
      .eq('customer_id', customerId)
      .order('job_number', { ascending: false });
    if (error || !data) return [];
    return data as unknown as CustomerJob[];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Paperwork + money rows for one customer
// ---------------------------------------------------------------------------

export type FinanceDocType = 'estimate' | 'contract' | 'invoice' | 'payment';

export interface CustomerFinanceRow {
  id: string;
  type: FinanceDocType;
  amount: number;
  occurred_on: string | null;
  description: string | null;
  status: string | null;
  document_number: string | null;
  document_path: string | null;
  /** 1 = as first created. The document NUMBER never changes; this does. */
  revision: number | null;
  document_meta: DocumentMeta | null;
  job_id: string | null;
  customer_id: string | null;
  created_at: string | null;
}

export type CustomerFinanceResult =
  | { status: 'ok'; entries: CustomerFinanceRow[] }
  | { status: 'unavailable' };

/**
 * Every estimate / contract / invoice / payment that belongs to this customer,
 * matched by `customer_id` OR by one of their jobs — both linkages exist in
 * the wild (documents made in the app stamp `customer_id`; rows imported from
 * the ops console and the email scanner often only carry `job_id`).
 *
 * `finance_entries` is admin-only, so a viewer gets `{status:'ok', entries:[]}`
 * — an empty Money tab, not an error banner.
 *
 * Pass `jobIds` when the caller already loaded the jobs list to save a query.
 */
export async function fetchCustomerFinance(
  customerId: string,
  jobIds?: string[],
): Promise<CustomerFinanceResult> {
  try {
    // The customer id reaches this function straight off a route param and is
    // interpolated into a PostgREST `or=` filter below, where a comma or a dot
    // would change what the filter means. Anything that is not a uuid stops
    // here.
    if (!UUID_RE.test(customerId)) return { status: 'ok', entries: [] };

    let ids = jobIds;
    if (!ids) ids = (await fetchCustomerJobs(customerId)).map((j) => j.id);
    const safeIds = ids.filter((id) => UUID_RE.test(id));

    const columns =
      'id, type, amount, occurred_on, description, status, document_number, document_path, revision, document_meta, job_id, customer_id, created_at';
    let query = supabase
      .from('finance_entries')
      .select(columns)
      .eq('company', COMPANY)
      .neq('status', 'void') // cancelled documents stay out of the Money tab and its per-project sums
      .in('type', ['estimate', 'contract', 'invoice', 'payment']);

    query =
      safeIds.length > 0
        ? query.or(`customer_id.eq.${customerId},job_id.in.(${safeIds.join(',')})`)
        : query.eq('customer_id', customerId);

    const { data, error } = await query.order('occurred_on', { ascending: false });
    if (error) return { status: 'unavailable' };

    const rows = (data ?? []) as unknown as CustomerFinanceRow[];
    return {
      status: 'ok',
      entries: rows.map((row) => ({ ...row, amount: Number(row.amount ?? 0) })),
    };
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------------------------------------------------------------------------
// Notes timeline
// ---------------------------------------------------------------------------

export interface CustomerNote {
  id: string;
  created_at: string;
  updated_at: string | null;
  /** A customer's note — or null for a LEAD's note (2026-10-09_lead_note_entries.sql). */
  customer_id: string | null;
  lead_id: string | null;
  job_id: string | null;
  body: string;
  author_email: string;
  pinned: boolean;
}

export type CustomerNotesResult =
  | { status: 'ok'; notes: CustomerNote[] }
  | { status: 'unavailable' };

/** The note timeline, pinned first then newest first. */
export async function fetchCustomerNotes(customerId: string): Promise<CustomerNotesResult> {
  return fetchRecordNotes({ customerId });
}

/**
 * A customer's or a LEAD's notes (2026-10-09: lead notes are entries too,
 * not one text box). RLS decides who reads a lead's: whoever can see the lead.
 */
export async function fetchRecordNotes(
  target: { customerId: string; leadId?: undefined } | { leadId: string; customerId?: undefined },
): Promise<CustomerNotesResult> {
  try {
    const { data, error } = await supabase
      .from('customer_notes')
      .select('id, created_at, updated_at, customer_id, lead_id, job_id, body, author_email, pinned')
      .eq('company', COMPANY)
      .eq(target.leadId ? 'lead_id' : 'customer_id', (target.leadId ?? target.customerId) as string)
      .order('pinned', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) return { status: 'unavailable' };
    return { status: 'ok', notes: (data ?? []) as unknown as CustomerNote[] };
  } catch {
    return { status: 'unavailable' };
  }
}

/**
 * Add a note. Every company member may — the crew knowing "gate code is 4417,
 * dog is friendly" is the entire point — but `cn_member_insert` only accepts
 * a note signed with your own email, so we send it explicitly rather than
 * relying on the column default.
 */
export async function addCustomerNote(params: {
  /** One of the two: a customer's note, or a lead's. */
  customerId?: string | null;
  leadId?: string | null;
  body: string;
  jobId?: string | null;
  pinned?: boolean;
}): Promise<MutationResult> {
  try {
    const body = params.body.trim();
    if (!body) return { ok: false, message: 'Write something first.' };

    const { data: userData } = await supabase.auth.getUser();
    const email = userData?.user?.email ?? null;
    if (!email) return { ok: false, message: 'Sign in to add a note.' };

    const { error } = await supabase.from('customer_notes').insert({
      company: COMPANY,
      customer_id: params.customerId ?? null,
      lead_id: params.customerId ? null : (params.leadId ?? null),
      job_id: params.jobId ?? null,
      body,
      author_email: email,
      pinned: params.pinned ?? false,
    });
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not save that note.', {
          denied: 'You can only add notes under your own name.',
        }),
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not save that note.' };
  }
}

/**
 * Edit a note. RLS allows the author (`cn_author_update`) or any admin
 * (`cn_admin_all`); zero rows back means neither applied.
 */
export async function updateCustomerNote(
  id: string,
  fields: { body?: string; pinned?: boolean },
): Promise<MutationResult> {
  try {
    const payload: Record<string, unknown> = {};
    if (fields.body !== undefined) {
      const body = fields.body.trim();
      if (!body) return { ok: false, message: 'A note needs some text.' };
      payload.body = body;
    }
    if (fields.pinned !== undefined) payload.pinned = fields.pinned;
    if (Object.keys(payload).length === 0) return { ok: true };

    const { data, error } = await supabase
      .from('customer_notes')
      .update(payload)
      .eq('company', COMPANY)
      .eq('id', id)
      .select('id');
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not save that note.', {
          denied: 'You can only edit your own notes.',
        }),
      };
    }
    if (!data || data.length === 0) {
      return { ok: false, message: 'You can only edit your own notes.' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not save that note.' };
  }
}

/**
 * Delete a note. Its author may (`cn_author_delete`, 2026-10-09) and admins
 * may delete any (`cn_admin_all`); zero rows back means neither applied.
 */
export async function deleteCustomerNote(id: string): Promise<MutationResult> {
  try {
    const { data, error } = await supabase
      .from('customer_notes')
      .delete()
      .eq('company', COMPANY)
      .eq('id', id)
      .select('id');
    if (error) {
      return {
        ok: false,
        message: crmError(error, 'Could not delete that note.', {
          denied: 'You can only delete your own notes.',
        }),
      };
    }
    if (!data || data.length === 0) {
      return { ok: false, message: 'You can only delete your own notes.' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not delete that note.' };
  }
}

// ---------------------------------------------------------------------------
// Lead conversion
// ---------------------------------------------------------------------------

export type ConvertLeadResult =
  | { ok: true; customerId: string; jobId: string | null; jobNumber: string | null; warning?: string }
  | { ok: false; message: string };

interface ConvertibleLead {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  converted_job_id: string | null;
  converted_customer_id: string | null;
  sms_opt_in_at: string | null;
  sms_opt_in_source: string | null;
  sms_opt_out_at: string | null;
  source: string | null;
  tag_service: string | null;
}

/** Linking a lead to a customer on file: fill the blanks, note what differs. */
async function fillCustomerFromLead(
  customerId: string,
  lead: ConvertibleLead,
): Promise<{ ok: true; name: string; address: string | null; warning?: string } | { ok: false; message: string }> {
  const { data, error } = await supabase
    .from('customers')
    .select('id, name, phone, email, address, tag_service, sms_opt_in_at, sms_opt_out_at, archived_at')
    .eq('company', COMPANY)
    .eq('id', customerId)
    .maybeSingle();
  if (error || !data) return { ok: false, message: 'Could not read that customer.' };
  const on = data as {
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    tag_service: string | null;
    sms_opt_in_at: string | null;
    sms_opt_out_at: string | null;
    archived_at: string | null;
  };
  if (on.archived_at) return { ok: false, message: `${on.name} is archived. Restore them first.` };

  const patch: Record<string, string> = {};
  const differs: string[] = [];
  const has = (v: string | null) => Boolean(v?.trim());
  if (has(lead.phone)) {
    if (!has(on.phone)) patch.phone = lead.phone!;
    else if (phoneKey(on.phone) !== phoneKey(lead.phone)) differs.push(`Phone: ${lead.phone}`);
  }
  if (has(lead.email)) {
    if (!has(on.email)) patch.email = lead.email!;
    else if (on.email!.trim().toLowerCase() !== lead.email!.trim().toLowerCase()) differs.push(`Email: ${lead.email}`);
  }
  if (has(lead.address)) {
    if (!has(on.address)) patch.address = lead.address!;
    else if ((streetKey(on.address) ?? on.address) !== (streetKey(lead.address) ?? lead.address)) {
      differs.push(`Address: ${lead.address}`);
    }
  }
  const service = lead.tag_service ?? serviceFromSource(lead.source);
  if (on.tag_service === null && service) patch.tag_service = service;
  // Consent and STOP belong to the handset, so only when it is the same one.
  if (patch.phone || (phoneKey(on.phone) !== null && phoneKey(on.phone) === phoneKey(lead.phone))) {
    if (!on.sms_opt_in_at && lead.sms_opt_in_at) {
      patch.sms_opt_in_at = lead.sms_opt_in_at;
      if (lead.sms_opt_in_source) patch.sms_opt_in_source = lead.sms_opt_in_source;
    }
    if (!on.sms_opt_out_at && lead.sms_opt_out_at) patch.sms_opt_out_at = lead.sms_opt_out_at;
  }
  if (Object.keys(patch).length > 0) {
    const { data: saved, error: patchError } = await supabase
      .from('customers')
      .update(patch)
      .eq('company', COMPANY)
      .eq('id', customerId)
      .select('id');
    if (patchError || !saved?.length) {
      return { ok: false, message: crmError(patchError, 'Only owners and operators can change customers.') };
    }
  }
  // Where the new work is: the lead's address first, else the one on file.
  const address = has(lead.address) ? lead.address : on.address;
  if (differs.length > 0) {
    const note = await addCustomerNote({ customerId, body: `From their lead (${lead.name}):\n${differs.join('\n')}` });
    if (!note.ok) return { ok: true, name: on.name, address, warning: `Not copied to ${on.name}: ${differs.join(', ')}.` };
  }
  return { ok: true, name: on.name, address };
}

/**
 * Turn a lead into a customer — a new one, or (`customerId`, 2026-12-29) one
 * we already have — optionally opening a project.
 *
 * ORDER MATTERS AND IT IS NOT ATOMIC. Supabase's REST API has no
 * multi-statement transaction, so this runs customer → job → lead in that
 * order deliberately: the customer is the row everything else points at, and
 * the lead is marked `won` LAST so a failure part-way leaves the lead sitting
 * in the funnel where somebody will notice it, rather than marking it won with
 * nothing behind it. A half-finished conversion is reported as a warning, not
 * swallowed. (Same reasoning as `documents.ts::splitPayment`.)
 *
 * An existing customer keeps everything on file: the lead only fills in blanks,
 * and a different phone, email or address is written to a note instead.
 */
export async function convertLeadToCustomer(
  leadId: string,
  options?: { createJob?: boolean; customerId?: string | null },
): Promise<ConvertLeadResult> {
  try {
    const { data: lead, error: leadError } = await supabase
      .from('leads')
      .select(
        'id, name, phone, email, address, notes, converted_job_id, converted_customer_id, status, sms_opt_in_at, sms_opt_in_source, sms_opt_out_at, source, tag_service',
      )
      .eq('company', COMPANY)
      .eq('id', leadId)
      .maybeSingle();
    if (leadError || !lead) {
      return { ok: false, message: 'Could not read that lead.' };
    }

    const row = lead as ConvertibleLead;
    if (row.converted_job_id) {
      return { ok: false, message: 'This lead already has a job, so it is already on a customer.' };
    }

    let customerId: string;
    let warning: string | undefined;
    let { name, address } = row;
    // Already linked (by another admin, or a try that stopped half way): stay
    // with that customer rather than make a second one.
    const existingId = options?.customerId ?? row.converted_customer_id ?? null;
    if (existingId) {
      const linked = await fillCustomerFromLead(existingId, row);
      if (!linked.ok) return linked;
      customerId = existingId;
      ({ name, address, warning } = linked);
    } else {
      // Consent recorded on the lead (website checkbox, server-stamped) travels
      // with the person; a converted customer must not lose their A2P record.
      // So does a STOP.
      const created = await createCustomerRow({
        name: row.name,
        phone: row.phone,
        email: row.email,
        address: row.address,
        notes: row.notes,
        sms_opt_in_at: row.sms_opt_in_at,
        sms_opt_in_source: row.sms_opt_in_source,
        sms_opt_out_at: row.sms_opt_out_at,
        // What the work is travels too (New Install, Solar Shield…). The type
        // tag does not: they are a Customer now, whatever they were as a lead.
        tag_service: row.tag_service ?? serviceFromSource(row.source),
      });
      if (!created.ok) return { ok: false, message: created.message };
      customerId = created.customer.id;
    }

    let jobId: string | null = null;
    let jobNumber: string | null = null;

    if (options?.createJob) {
      // Lazy so `lib/crm.ts` never statically depends on `lib/jobs.ts` — see
      // the DEPENDENCY DIRECTION note at the top of this file.
      const { createJob } = await import('@/lib/jobs');
      const job = await createJob({
        name,
        description: row.notes,
        status: statusForStage('Pending Estimate'),
        stage: 'Pending Estimate',
        address,
        customer_id: customerId,
        project_manager: null,
        project_manager_phone: null,
        completed_on: null,
        module_count: null,
        module_watts: null,
        job_type: null,
        critter_guard_panels: null,
        has_critter_guard: false,
      });
      if (job.ok) {
        jobId = job.id;
        jobNumber = job.jobNumber;
      } else {
        warning = `${warning ? `${warning} ` : ''}${name} is a customer now, but the project could not be created: ${job.message}`;
      }
    }

    // `converted_customer_id` (2026-12-13) fires the server trigger that moves
    // the lead's texts, calls, note entries and tasks onto the customer, so
    // its thread has the whole history.
    const { data: moved, error: updateError } = await supabase
      .from('leads')
      .update({ status: 'won', converted_customer_id: customerId, ...(jobId ? { converted_job_id: jobId } : {}) })
      .eq('company', COMPANY)
      .eq('id', leadId)
      .select('id');
    if (updateError || !moved?.length) {
      warning =
        (warning ? warning + ' ' : '') +
        'The customer is ready, but the lead still shows as open. Convert it again and pick this customer.';
    }

    return { ok: true, customerId, jobId, jobNumber, warning };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not convert that lead.' };
  }
}

// ---------------------------------------------------------------------------
// Unread inbound texts (badges only — the comms client is Workstream G)
// ---------------------------------------------------------------------------

/**
 * How many unread inbound messages each customer has, for the list's unread
 * dot. `messages` is admin-only on all four verbs, so a viewer gets an empty
 * Map and simply sees no dots. Returns an empty Map on ANY problem — the
 * table may not exist on a database that has not taken the comms migration.
 */
export async function fetchUnreadByCustomer(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const { data, error } = await supabase
      .from('messages')
      .select('customer_id')
      .eq('company', COMPANY)
      .eq('direction', 'in')
      .is('read_at', null);
    if (error || !data) return counts;
    for (const row of data as { customer_id: string | null }[]) {
      if (!row.customer_id) continue;
      counts.set(row.customer_id, (counts.get(row.customer_id) ?? 0) + 1);
    }
  } catch {
    // No badges. Never a crash.
  }
  return counts;
}
