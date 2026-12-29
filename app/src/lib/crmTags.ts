/**
 * CRM tags (2026-12-28, Devon): every person in the CRM carries two.
 *
 *   type     what kind of contact   Lead · Customer · Referral Network · Cold Call
 *   service  what the work is       New Install · D&R · Solar Shield · Service Call
 *
 * The pick list is the `crm_tags` table and it grows: an owner or the sales
 * manager types a new one on any record and everybody can use it. Each record
 * keeps its tag as text in `tag_type` / `tag_service`:
 *
 *   null   automatic — worked out here from what the record already says
 *   ''     "No tag", picked on purpose
 *   text   that tag
 *
 * Automatic is the point of the null: a Facebook "New Install" lead or a
 * customer with an R&R job is tagged the moment it exists, with nobody typing.
 *
 * DEPENDENCY DIRECTION: lib/crm.ts and lib/crmWorkspace.ts import this file,
 * so it imports from them only as types.
 */

import { type WorkspaceRecord } from '@/lib/crmWorkspace';
import { supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';

export type TagKind = 'type' | 'service';

export interface CrmTag {
  kind: TagKind;
  label: string;
}

/** The four types the workspace itself understands (the lenses follow them). */
export const TYPE_LEAD = 'Lead';
export const TYPE_CUSTOMER = 'Customer';
export const TYPE_REFERRAL = 'Referral Network';
export const TYPE_COLD_CALL = 'Cold Call';

const SERVICE_NEW_INSTALL = 'New Install';
const SERVICE_DR = 'D&R';
const SERVICE_SHIELD = 'Solar Shield';
const SERVICE_CALL = 'Service Call';

/** Same list the migration seeds; used when the table cannot be read. */
const DEFAULT_TAGS: CrmTag[] = [
  { kind: 'type', label: TYPE_LEAD },
  { kind: 'type', label: TYPE_CUSTOMER },
  { kind: 'type', label: TYPE_REFERRAL },
  { kind: 'type', label: TYPE_COLD_CALL },
  { kind: 'service', label: SERVICE_NEW_INSTALL },
  { kind: 'service', label: SERVICE_DR },
  { kind: 'service', label: SERVICE_SHIELD },
  { kind: 'service', label: SERVICE_CALL },
];

export const TAG_MAX = 40;

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** "Facebook · Detach & Reset" → D&R. null when the source does not say. */
export function serviceFromSource(source: string | null | undefined): string | null {
  const s = (source ?? '').toLowerCase();
  if (/new install/.test(s)) return SERVICE_NEW_INSTALL;
  if (/detach|d&r|r&r|remove (and|&) re/.test(s)) return SERVICE_DR;
  if (/solar shield/.test(s)) return SERVICE_SHIELD;
  if (/service call|repair/.test(s)) return SERVICE_CALL;
  return null;
}

function serviceFromJobType(jobType: string | null | undefined): string | null {
  switch (jobType) {
    case 'Install':
      return SERVICE_NEW_INSTALL;
    case 'R&R':
    case 'Reinstall':
      return SERVICE_DR;
    case 'Cleaning':
    case 'Inspection':
      return SERVICE_CALL;
    default:
      return null;
  }
}

/** What a tag reads as when nobody has picked one. */
export function automaticTag(record: WorkspaceRecord, kind: TagKind): string | null {
  if (kind === 'type') {
    if (record.kind === 'lead') return TYPE_LEAD;
    return record.referral ? TYPE_REFERRAL : TYPE_CUSTOMER;
  }
  if (record.kind === 'lead') return serviceFromSource(record.lead?.source);
  // On a plan = Solar Shield, unless there is other work open right now.
  const job = record.currentJob;
  const fromJob = job?.stage === 'Service Call' ? SERVICE_CALL : serviceFromJobType(job?.job_type);
  if (record.customer?.plan_tier && (!fromJob || fromJob === SERVICE_CALL || job?.stage === 'Complete')) {
    return SERVICE_SHIELD;
  }
  return fromJob;
}

/** The two tags a record shows. null = nothing to show. */
export function tagsOf(record: WorkspaceRecord): { type: string | null; service: string | null } {
  const row = record.kind === 'lead' ? record.lead : record.customer;
  const read = (stored: string | null | undefined, kind: TagKind) =>
    stored == null ? automaticTag(record, kind) : stored.trim() || null;
  return { type: read(row?.tag_type, 'type'), service: read(row?.tag_service, 'service') };
}

/** A lead tagged Cold Call: its own lens, and not counted with the leads. */
export function isColdCall(record: WorkspaceRecord): boolean {
  return record.kind === 'lead' && same(record.lead?.tag_type, TYPE_COLD_CALL);
}

/** The Referral network lens: partners on file, plus a lead tagged as one. */
export function isReferral(record: WorkspaceRecord): boolean {
  return record.referral === true || (record.kind === 'lead' && same(record.lead?.tag_type, TYPE_REFERRAL));
}

/** The Leads lens: every lead that is neither a cold call nor a referral partner. */
export function isPlainLead(record: WorkspaceRecord): boolean {
  return record.kind === 'lead' && !isColdCall(record) && !isReferral(record);
}

/**
 * Why this type cannot be picked on this record, or null when it can. Being a
 * customer is a real thing with jobs and money behind it, so a tag alone never
 * turns a lead into one (or back). An admin picking Customer on a lead gets the
 * convert box instead (`RecordTags`, 2026-12-29); everyone else gets this hint.
 */
export function typeBlocked(record: WorkspaceRecord, label: string): string | null {
  if (record.kind === 'lead' && same(label, TYPE_CUSTOMER)) return 'admins only';
  if (record.kind === 'customer' && (same(label, TYPE_LEAD) || same(label, TYPE_COLD_CALL))) return 'leads only';
  return null;
}

export async function fetchCrmTags(): Promise<CrmTag[]> {
  try {
    const { data, error } = await supabase
      .from('crm_tags')
      .select('kind, label')
      .eq('company', COMPANY)
      .order('sort')
      .order('label');
    if (error || !data?.length) return DEFAULT_TAGS;
    return data as CrmTag[];
  } catch {
    return DEFAULT_TAGS;
  }
}

/** Add a tag to the pick list. One that exists already (any case) is reused. */
export async function createCrmTag(
  kind: TagKind,
  text: string,
): Promise<{ ok: true; label: string } | { ok: false; message: string }> {
  const label = text.trim().replace(/\s+/g, ' ');
  if (!label) return { ok: false, message: 'Type a name for the tag.' };
  if (label.length > TAG_MAX) return { ok: false, message: `Keep a tag under ${TAG_MAX} letters.` };
  try {
    const { data: auth } = await supabase.auth.getSession();
    const email = auth.session?.user.email;
    if (!email) return { ok: false, message: 'Sign in again to add a tag.' };
    const { error } = await supabase.from('crm_tags').insert({ company: COMPANY, kind, label, created_by: email });
    if (!error) return { ok: true, label };
    if (error.code === '23505') {
      const existing = (await fetchCrmTags()).find((t) => t.kind === kind && same(t.label, label));
      return { ok: true, label: existing?.label ?? label };
    }
    if (error.code === '42501') return { ok: false, message: 'Only owners and the sales manager can add tags.' };
    return { ok: false, message: error.message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not add that tag.' };
  }
}

/** Put a tag on a record. `label` null = "No tag". */
export async function setRecordTag(
  record: WorkspaceRecord,
  kind: TagKind,
  label: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const column = kind === 'type' ? 'tag_type' : 'tag_service';
  let patch: Record<string, string | null>;
  if (kind === 'type' && record.kind === 'customer' && (same(label, TYPE_CUSTOMER) || same(label, TYPE_REFERRAL))) {
    // These two ARE the record's contact type (it drives the lists and counts).
    patch = { tag_type: null, contact_type: same(label, TYPE_REFERRAL) ? 'referral_network' : 'customer' };
  } else {
    // Picking what it would say anyway keeps it automatic.
    patch = { [column]: label === null ? '' : same(label, automaticTag(record, kind)) ? null : label };
  }
  try {
    const { data, error } = await supabase
      .from(record.kind === 'lead' ? 'leads' : 'customers')
      .update(patch)
      .eq('id', record.id)
      .select('id');
    if (error) return { ok: false, message: error.message };
    if (!data?.length) return { ok: false, message: 'Not saved. You cannot edit this record.' };
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not save the tag.' };
  }
}
