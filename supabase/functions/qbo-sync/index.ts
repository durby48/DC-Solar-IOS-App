/**
 * qbo-sync — automatic app → QuickBooks sync for jobs, estimates and invoices (2026-12-07).
 *
 * Devon: "Build the automatic sync." QuickBooks is the system of record; the app
 * creates the job and its documents, and this function puts them in QuickBooks
 * the moment they change, without anyone running scripts/qbo/import.mjs.
 *
 *   { action: 'job', jobId }         customer + sub-customer "DC-26xxx <job name>"
 *                                    (qbo_links 'customer' / 'project'), then the
 *                                    job's estimates and invoice.
 *   { action: 'estimate', entryId }  QuickBooks Estimate (qbo_links 'estimate').
 *   { action: 'invoice', entryId | jobId }
 *                                    QuickBooks Invoice (qbo_links 'invoice') — only
 *                                    when the job is BILLED (a payment, or stage
 *                                    Pending Payment / Complete) and only for the job's
 *                                    latest non-void, non-"-Contract" invoice: exactly
 *                                    scripts/qbo/import.mjs's rule, so a later import run
 *                                    agrees with what this made. DocNumber = job number.
 *   { action: 'sweep', dryRun?, full?, limit? }
 *                                    everything above that is missing or changed.
 *   { action: 'status' }             per-job state for the app (linked / pending / error).
 *
 * RULES (Devon):
 *   - NEVER create Purchases, Deposits or Payments — Chase's bank feed brings bank
 *     money in (FEED_START 2026-10-15). NEVER tag an expense to a job — Devon
 *     confirms every one himself (qbo-books 'assign' / 'match_app').
 *   - Idempotent through qbo_links. Before creating, QuickBooks is searched (customer
 *     by DisplayName, invoice/estimate by DocNumber) so a lost link never duplicates.
 *   - Existing links made before this function (app_fp null) are ADOPTED as they are:
 *     only changes made in the app from now on are pushed.
 *   - Updates keep TxnDate, DocNumber and CustomerRef, replace only the lines, and
 *     carry the existing line Ids (QuickBooks refuses to replace a line matched to a
 *     bank-feed transaction).
 *   - Sub-customers are renamed only when QuickBooks still shows the name this sync
 *     last gave it, it is not a Project (Devon may convert some by hand — same
 *     Customer Id, IsProject true; never renamed or re-parented) and it is active.
 *     A changed customer on a job is reported, never re-parented.
 *   - Every write and every failure → public.qbo_sync_log (admins read).
 *
 * AUTH: verify_jwt OFF, and no shared secret. Two ways in:
 *   { queueId }  — the database's triggers and crons (qbo_sync_enqueue) store the request
 *                  in public.qbo_sync_queue and POST only its id. The row is taken once,
 *                  within an hour, and ITS payload runs — a caller cannot choose what runs.
 *                  Answered 202 at once (pg_net gives up after 10 s); the work finishes in
 *                  EdgeRuntime.waitUntil.
 *   a signed-in owner / operator / developer (the app's "Sync now" / status).
 */

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { client, liveConnection, readEnv } from '../qbo-books/index.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const COMPANY = 'dc-solar';
/** BOOKS_START — nothing is dated earlier in QuickBooks. */
const BOOKS_START = '2026-06-26';
const BILLED_STAGES = new Set(['Pending Payment', 'Complete']);

type Qbo = ReturnType<typeof client>;
type Env = Exclude<ReturnType<typeof readEnv>, string>;

const json = (payload: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...CORS_HEADERS } });
const money = (n: unknown) => Math.round(Number(n) * 100) / 100;
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function sha1(v: unknown): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(v)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ data

type Job = {
  id: string;
  job_number: string | null;
  name: string | null;
  customer_id: string | null;
  stage: string | null;
  job_type: string | null;
  is_internal: boolean | null;
  address: string | null;
};
type Entry = {
  id: string;
  type: string;
  status: string | null;
  amount: number;
  job_id: string | null;
  customer_id: string | null;
  occurred_on: string | null;
  created_at: string;
  document_number: string | null;
  line_items: { name?: string; qty?: number; rate?: number }[] | null;
  document_meta: { valid_until?: string | null } | null;
};
type Link = { app_kind: string; app_key: string; qbo_type: string; qbo_id: string; sync_token: string | null; app_ids: string[] | null; app_fp: string | null };

const JOB_COLS = 'id, job_number, name, customer_id, stage, job_type, is_internal, address';
const ENTRY_COLS = 'id, type, status, amount, job_id, customer_id, occurred_on, created_at, document_number, line_items, document_meta';

const projectName = (j: Job) => `${j.job_number ?? ''} ${j.name ?? ''}`.replace(/\s+/g, ' ').trim().slice(0, 100);
/** Income item, as scripts/qbo/fix-2026-11-21.ts picks it. */
const incomeKind = (j: Job) => {
  const t = `${j.job_type ?? ''} ${j.name ?? ''}`.toLowerCase();
  if (/critter/.test(t)) return 'critter';
  if (/clean|inspection|service/.test(t)) return 'service';
  if (/\br&r\b|reinstall|remov/.test(t)) return 'rr';
  return 'install';
};
/** Newest first, as import.mjs compares (occurred_on, then created_at). */
const newer = (a: Entry, b: Entry) =>
  (a.occurred_on ?? '') !== (b.occurred_on ?? '') ? (a.occurred_on ?? '') > (b.occurred_on ?? '') : a.created_at > b.created_at;

class Ctx {
  qboClient: Qbo | null = null;
  links = new Map<string, Link>();
  constructor(public env: Env, public admin: SupabaseClient) {}

  async qbo(): Promise<Qbo> {
    if (!this.qboClient) this.qboClient = client(this.env, await liveConnection(this.env, this.admin, COMPANY));
    return this.qboClient;
  }
  async loadLinks() {
    const out = new Map<string, Link>();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.admin
        .from('qbo_links')
        .select('app_kind, app_key, qbo_type, qbo_id, sync_token, app_ids, app_fp')
        .eq('company', COMPANY)
        .in('app_kind', ['customer', 'project', 'estimate', 'invoice', 'item'])
        .range(from, from + 999);
      if (error) throw new Error(`qbo_links: ${error.message}`);
      for (const l of (data ?? []) as Link[]) out.set(`${l.app_kind}|${l.app_key}`, l);
      if ((data ?? []).length < 1000) break;
    }
    this.links = out;
  }
  link(kind: string, key: string) {
    return this.links.get(`${kind}|${key}`);
  }
  async saveLink(kind: string, key: string, qboType: string, qboId: string, extra: Partial<Link> = {}) {
    const row = {
      company: COMPANY, app_kind: kind, app_key: key, qbo_type: qboType, qbo_id: qboId,
      app_ids: extra.app_ids ?? [key], synced_at: new Date().toISOString(),
      ...(extra.sync_token !== undefined ? { sync_token: extra.sync_token } : {}),
      ...(extra.app_fp !== undefined ? { app_fp: extra.app_fp } : {}),
    };
    const { error } = await this.admin.from('qbo_links').upsert(row);
    if (error) throw new Error(`qbo_links write: ${error.message}`);
    this.links.set(`${kind}|${key}`, { ...(this.links.get(`${kind}|${key}`) ?? ({} as Link)), ...row } as Link);
  }
  async setFp(kind: string, key: string, fp: string, syncToken?: string) {
    const patch: Record<string, unknown> = { app_fp: fp, synced_at: new Date().toISOString() };
    if (syncToken) patch.sync_token = syncToken;
    await this.admin.from('qbo_links').update(patch).eq('company', COMPANY).eq('app_kind', kind).eq('app_key', key);
    const l = this.links.get(`${kind}|${key}`);
    if (l) l.app_fp = fp;
  }
}

// ------------------------------------------------------------------ log

type Outcome = { kind: string; appId: string | null; jobId: string | null; ok: boolean; action: string; qboId?: string | null; message?: string };

async function log(ctx: Ctx, o: Outcome) {
  // A failure that repeats every hour is logged once a day, not 24 times.
  if (!o.ok && (o.appId || o.jobId)) {
    const q = ctx.admin.from('qbo_sync_log').select('ok, message, created_at').eq('kind', o.kind);
    const { data } = await (o.appId ? q.eq('app_id', o.appId) : q.eq('job_id', o.jobId!).is('app_id', null))
      .order('id', { ascending: false }).limit(1);
    const last = (data ?? [])[0] as { ok: boolean; message: string | null; created_at: string } | undefined;
    if (last && !last.ok && last.message === (o.message ?? null) && Date.now() - Date.parse(last.created_at) < 20 * 3600 * 1000) return;
  }
  await ctx.admin.from('qbo_sync_log').insert({
    company: COMPANY, kind: o.kind, app_id: o.appId, job_id: o.jobId, ok: o.ok, action: o.action,
    qbo_id: o.qboId ?? null, message: o.message?.slice(0, 2000) ?? null,
  });
}

class Skip extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run fn while holding `key`; wait (up to ~20 s) while another worker holds it. */
async function withClaim<T>(ctx: Ctx, key: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 10; i += 1) {
    const { data: got } = await ctx.admin.rpc('qbo_sync_claim', { p_key: key });
    if (got === true) {
      try {
        return await fn();
      } finally {
        await ctx.admin.rpc('qbo_sync_release', { p_key: key });
      }
    }
    await sleep(2000);
  }
  throw new Skip('Another sync of the same record is still running — the next sweep retries.');
}

async function reloadLink(ctx: Ctx, kind: string, key: string) {
  const { data } = await ctx.admin.from('qbo_links').select('app_kind, app_key, qbo_type, qbo_id, sync_token, app_ids, app_fp')
    .eq('company', COMPANY).eq('app_kind', kind).eq('app_key', key).maybeSingle();
  if (data) ctx.links.set(`${kind}|${key}`, data as Link);
  return data as Link | null;
}

/** Run one unit under a claim; every error is logged, never thrown. */
async function unit(ctx: Ctx, key: string, base: Omit<Outcome, 'ok' | 'action'>, fn: () => Promise<Omit<Outcome, 'kind' | 'appId' | 'jobId'> | null>) {
  const { data: got } = await ctx.admin.rpc('qbo_sync_claim', { p_key: key });
  if (got !== true) return { ...base, ok: true, action: 'busy' } as Outcome;
  try {
    const r = await fn();
    if (!r) return { ...base, ok: true, action: 'unchanged' } as Outcome;
    const out = { ...base, ...r } as Outcome;
    await log(ctx, out);
    return out;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const out = { ...base, ok: false, action: e instanceof Skip ? 'skipped' : 'error', message } as Outcome;
    await log(ctx, out);
    return out;
  } finally {
    await ctx.admin.rpc('qbo_sync_release', { p_key: key });
  }
}

// ------------------------------------------------------------------ customers + sub-customers

async function findCustomer(qbo: Qbo, displayName: string) {
  const rows = await qbo.query(`select * from Customer where DisplayName = '${esc(displayName)}' and Active in (true, false)`);
  return rows[0] as Record<string, any> | undefined;
}
const isDuplicate = (e: unknown) => /duplicate|already (exists|using)/i.test(e instanceof Error ? e.message : '');

async function ensureCustomer(ctx: Ctx, customerId: string): Promise<string> {
  const have = ctx.link('customer', customerId);
  if (have) return have.qbo_id;
  return await withClaim(ctx, `customer:${customerId}`, async () => {
    const again = await reloadLink(ctx, 'customer', customerId);
    return again ? again.qbo_id : await createCustomer(ctx, customerId);
  });
}

async function createCustomer(ctx: Ctx, customerId: string): Promise<string> {
  const { data } = await ctx.admin.from('customers').select('id, name, email, phone, address').eq('id', customerId).maybeSingle();
  const c = data as { id: string; name: string; email?: string; phone?: string; address?: string } | null;
  if (!c?.name) throw new Skip('The job’s customer is missing in the app.');
  const qbo = await ctx.qbo();
  const name = c.name.trim().slice(0, 100);
  const existing = await findCustomer(qbo, name);
  if (existing && !existing.Job && existing.Active !== false) {
    await ctx.saveLink('customer', c.id, 'Customer', existing.Id);
    return existing.Id;
  }
  const body: Record<string, unknown> = { DisplayName: name, CompanyName: name };
  if (c.email && /@/.test(c.email)) body.PrimaryEmailAddr = { Address: c.email };
  if (c.phone) body.PrimaryPhone = { FreeFormNumber: c.phone };
  if (c.address) body.BillAddr = { Line1: c.address.slice(0, 500) };
  let created: Record<string, any>;
  try {
    created = (await qbo.post('customer', existing ? { ...body, DisplayName: `${name} (customer)`.slice(0, 100) } : body)).Customer;
  } catch (e) {
    // The name is used by a vendor / employee (QuickBooks names are unique across all three).
    if (!isDuplicate(e)) throw e;
    const alt = `${name} (customer)`.slice(0, 100);
    const again = await findCustomer(qbo, alt);
    created = again && !again.Job ? again : (await qbo.post('customer', { ...body, DisplayName: alt })).Customer;
  }
  await ctx.saveLink('customer', c.id, 'Customer', created.Id);
  return created.Id;
}

/** The job's sub-customer: adopt, create, or rename when it is safe. */
async function syncJob(ctx: Ctx, job: Job): Promise<Omit<Outcome, 'kind' | 'appId' | 'jobId'> | null> {
  if (job.is_internal) return null;
  const want = projectName(job);
  const link = ctx.link('project', job.id);

  if (!link && (await reloadLink(ctx, 'project', job.id))) return null; // another worker just made it
  if (!link) {
    if (!job.customer_id) throw new Skip(`${job.job_number ?? 'This job'} has no customer — give it one in the app and it syncs.`);
    if (!job.job_number) throw new Skip('The job has no job number yet.');
    const parent = await ensureCustomer(ctx, job.customer_id);
    const qbo = await ctx.qbo();
    const taken = new Set([...ctx.links.values()].filter((l) => l.app_kind === 'project').map((l) => l.qbo_id));
    const existing = await findCustomer(qbo, want);
    if (existing) {
      if (taken.has(existing.Id)) throw new Error(`QuickBooks customer "${want}" (Id ${existing.Id}) is already linked to another app job.`);
      if (!existing.Job || existing.ParentRef?.value !== parent || existing.Active === false) {
        throw new Error(`QuickBooks already has a customer named "${want}" (Id ${existing.Id}) that is ${existing.Active === false ? 'inactive' : 'not under this job’s customer'} — rename or link it in QuickBooks.`);
      }
      await ctx.saveLink('project', job.id, 'Customer', existing.Id, { app_fp: `name:${want}` });
      return { ok: true, action: 'linked', qboId: existing.Id, message: `Linked to the existing QuickBooks sub-customer "${want}".` };
    }
    const body: Record<string, unknown> = { DisplayName: want, Job: true, BillWithParent: false, ParentRef: { value: parent } };
    if (job.address) body.ShipAddr = { Line1: job.address.slice(0, 500) };
    const created = (await qbo.post('customer', body)).Customer;
    await ctx.saveLink('project', job.id, 'Customer', created.Id, { sync_token: created.SyncToken, app_fp: `name:${want}` });
    return { ok: true, action: 'created', qboId: created.Id, message: `Sub-customer "${want}"` };
  }

  // Linked: nothing to do while the app name is the one last synced.
  if (link.app_fp === `name:${want}`) return await checkParent(ctx, job, link);
  const qbo = await ctx.qbo();
  const cur = (await qbo.get(`customer/${link.qbo_id}`)).Customer as Record<string, any>;
  if (cur.DisplayName === want) {
    await ctx.setFp('project', job.id, `name:${want}`);
    return await checkParent(ctx, job, link);
  }
  if (link.app_fp == null) {
    // Made before the automatic sync with a different name: keep the name QuickBooks has.
    await ctx.setFp('project', job.id, `held:${cur.DisplayName}`);
    return { ok: true, action: 'skipped', qboId: link.qbo_id, message: `QuickBooks calls it "${cur.DisplayName}", the app "${want}" — left as QuickBooks has it (it was named before the automatic sync).` };
  }
  const lastName = link.app_fp.replace(/^(name|held):/, '');
  if (link.app_fp.startsWith('held:') && cur.DisplayName === lastName) return null; // still held
  if (cur.IsProject) throw new Skip(`It is a QuickBooks Project now — renamed by hand only ("${cur.DisplayName}" vs app "${want}").`);
  if (cur.Active === false) throw new Skip(`The QuickBooks sub-customer "${cur.DisplayName}" is inactive — not renamed.`);
  if (cur.DisplayName !== lastName) {
    await ctx.setFp('project', job.id, `held:${cur.DisplayName}`);
    return { ok: true, action: 'skipped', qboId: link.qbo_id, message: `Renamed in QuickBooks by hand to "${cur.DisplayName}" — the app name "${want}" was not pushed.` };
  }
  try {
    const saved = (await qbo.post('customer', { Id: cur.Id, SyncToken: cur.SyncToken, sparse: true, DisplayName: want })).Customer;
    await ctx.setFp('project', job.id, `name:${want}`, saved.SyncToken);
    return { ok: true, action: 'renamed', qboId: link.qbo_id, message: `"${cur.DisplayName}" → "${want}"` };
  } catch (e) {
    if (isDuplicate(e)) throw new Error(`Cannot rename to "${want}": another QuickBooks name already uses it.`);
    throw e;
  }
}

/** The job's customer changed in the app: report it, never re-parent. */
async function checkParent(ctx: Ctx, job: Job, link: Link) {
  if (!job.customer_id) return null;
  const parent = ctx.link('customer', job.customer_id)?.qbo_id;
  if (!parent) {
    const { data } = await ctx.admin.from('qbo_sync_log').select('id').eq('kind', 'job').eq('app_id', job.id).eq('action', 'parent').limit(1);
    if ((data ?? []).length) return null;
    // Only worth a QuickBooks call when the customer has no link at all.
    const qbo = await ctx.qbo();
    const cur = (await qbo.get(`customer/${link.qbo_id}`)).Customer as Record<string, any>;
    const { data: c } = await ctx.admin.from('customers').select('name').eq('id', job.customer_id).maybeSingle();
    return {
      ok: false, action: 'parent', qboId: link.qbo_id,
      message: `The app’s customer for this job (${(c as { name?: string } | null)?.name ?? 'unknown'}) is not the QuickBooks parent (${cur.ParentRef?.name ?? '?'}). Move it in QuickBooks by hand if the app is right.`,
    };
  }
  return null;
}

// ------------------------------------------------------------------ estimates + invoices

type DocLine = { description: string; qty: number; rate: number; amount: number };

function docLines(e: Entry, job: Job): DocLine[] {
  const items = Array.isArray(e.line_items) ? e.line_items : [];
  let lines = items.map((li) => {
    const qty = Number(li.qty) || 1;
    const rate = Number(li.rate) || 0;
    return { description: String(li.name ?? '').slice(0, 4000), qty, rate, amount: money(qty * rate) };
  });
  if (!lines.length || Math.abs(lines.reduce((s, l) => s + l.amount, 0) - Number(e.amount)) > 0.005) {
    lines = [{ description: (job.name ?? '').slice(0, 4000), qty: 1, rate: money(e.amount), amount: money(e.amount) }];
  }
  return lines;
}

function qboLines(lines: DocLine[], itemId: string) {
  return lines.map((l) => ({
    DetailType: 'SalesItemLineDetail', Amount: l.amount, Description: l.description,
    SalesItemLineDetail: { ItemRef: { value: itemId }, Qty: l.qty, UnitPrice: l.rate },
  }));
}

/** carryLineIds (scripts/qbo/import.mjs): reuse existing line Ids so bank-feed matches survive a full update. */
function carryLineIds(lines: Record<string, any>[], current: Record<string, any>[]) {
  const keyOf = (l: Record<string, any>) => `${l.DetailType}|${l.SalesItemLineDetail?.ItemRef?.value ?? ''}`;
  const pool = current.filter((l) => l.Id && l.DetailType === 'SalesItemLineDetail');
  const used = new Set<string>();
  const take = (pred: (c: Record<string, any>) => boolean) => {
    const hit = pool.find((c) => !used.has(c.Id) && pred(c));
    if (hit) used.add(hit.Id);
    return hit;
  };
  return lines.map((l) => {
    const k = keyOf(l);
    const hit = take((c) => keyOf(c) === k && Number(c.Amount) === Number(l.Amount)) ?? take((c) => keyOf(c) === k);
    return hit ? { ...l, Id: hit.Id } : l;
  });
}

function itemFor(ctx: Ctx, job: Job) {
  const kind = incomeKind(job);
  const id = ctx.link('item', kind)?.qbo_id;
  if (!id) throw new Error(`No QuickBooks item linked for income kind "${kind}" (qbo_links 'item').`);
  return id;
}

async function ensureJobLinked(ctx: Ctx, job: Job): Promise<string> {
  const have = ctx.link('project', job.id);
  if (have) return have.qbo_id;
  return await withClaim(ctx, `job:${job.id}`, async () => {
    const again = await reloadLink(ctx, 'project', job.id);
    if (again) return again.qbo_id;
    const r = await syncJob(ctx, job);
    if (r) await log(ctx, { kind: 'job', appId: job.id, jobId: job.id, ...r });
    const now = ctx.link('project', job.id);
    if (!now) throw new Skip('The job is not in QuickBooks yet.');
    return now.qbo_id;
  });
}

async function syncEstimate(ctx: Ctx, e: Entry, job: Job | null): Promise<Omit<Outcome, 'kind' | 'appId' | 'jobId'> | null> {
  const link = ctx.link('estimate', e.id);
  if (e.status === 'void') {
    if (!link) return null;
    const qbo = await ctx.qbo();
    const cur = (await qbo.get(`estimate/${link.qbo_id}`).catch(() => null))?.Estimate as Record<string, any> | undefined;
    if (cur && (cur.TxnStatus ?? 'Pending') === 'Pending' && !(cur.LinkedTxn ?? []).length) {
      await qbo.post('estimate?operation=delete', { Id: cur.Id, SyncToken: cur.SyncToken });
    } else if (cur) {
      throw new Skip(`Voided in the app, but QuickBooks estimate ${cur.DocNumber ?? cur.Id} is ${cur.TxnStatus ?? 'in use'} — left as is.`);
    }
    await ctx.admin.from('qbo_links').delete().eq('company', COMPANY).eq('app_kind', 'estimate').eq('app_key', e.id);
    ctx.links.delete(`estimate|${e.id}`);
    return { ok: true, action: 'deleted', qboId: link.qbo_id, message: 'Estimate voided in the app — removed from QuickBooks (estimates do not post).' };
  }
  if (!job) return null; // an estimate not on a job stays out of QuickBooks
  if (job.is_internal) return null;
  const lines = docLines(e, job);
  const expiry = e.document_meta?.valid_until ?? null;
  const fp = await sha1({ amount: money(e.amount), lines, expiry });
  if (link && link.app_fp === fp) return null;
  const qbo = await ctx.qbo();
  const itemId = itemFor(ctx, job);

  if (link) {
    if (link.app_fp == null) {
      await ctx.setFp('estimate', e.id, fp);
      return null;
    }
    const cur = (await qbo.get(`estimate/${link.qbo_id}`)).Estimate as Record<string, any>;
    const body = { ...cur, Line: carryLineIds(qboLines(lines, itemId), cur.Line ?? []), ...(expiry ? { ExpirationDate: expiry } : {}) };
    delete (body as Record<string, unknown>).TotalAmt;
    const saved = (await qbo.post('estimate', body)).Estimate;
    await ctx.setFp('estimate', e.id, fp, saved.SyncToken);
    return { ok: true, action: 'updated', qboId: saved.Id, message: `Estimate ${saved.DocNumber ?? ''} $${saved.TotalAmt}` };
  }

  const customer = await ensureJobLinked(ctx, job);
  const docNumber = (e.document_number ?? '').slice(0, 21) || null;
  if (docNumber) {
    const found = (await qbo.query(`select * from Estimate where DocNumber = '${esc(docNumber)}'`))[0];
    if (found) {
      if (Math.abs(Number(found.TotalAmt) - money(e.amount)) > 0.005) {
        throw new Error(`QuickBooks already has estimate ${docNumber} for $${found.TotalAmt}, the app says $${money(e.amount)} — not created; fix or link it by hand.`);
      }
      await ctx.saveLink('estimate', e.id, 'Estimate', found.Id, { sync_token: found.SyncToken, app_fp: fp });
      return { ok: true, action: 'linked', qboId: found.Id, message: `Linked to existing estimate ${docNumber}` };
    }
  }
  const txnDate = (e.occurred_on ?? e.created_at.slice(0, 10));
  const status = e.status === 'accepted' ? 'Accepted' : BILLED_STAGES.has(job.stage ?? '') ? 'Closed' : 'Pending';
  const created = (await qbo.post('estimate', {
    CustomerRef: { value: customer },
    TxnDate: txnDate < BOOKS_START ? BOOKS_START : txnDate,
    ...(docNumber ? { DocNumber: docNumber } : {}),
    ...(expiry ? { ExpirationDate: expiry } : {}),
    TxnStatus: status,
    PrivateNote: `DC Solar app · ${e.id}`,
    Line: qboLines(lines, itemId),
  })).Estimate;
  await ctx.saveLink('estimate', e.id, 'Estimate', created.Id, { sync_token: created.SyncToken, app_fp: fp });
  return { ok: true, action: 'created', qboId: created.Id, message: `Estimate ${docNumber ?? ''} $${created.TotalAmt}` };
}

type BillingInfo = { invoice: Entry | null; invoices: Entry[]; paid: number; firstPay: string | null; billed: boolean };

async function billing(ctx: Ctx, job: Job): Promise<BillingInfo> {
  const { data } = await ctx.admin.from('finance_entries').select(ENTRY_COLS).eq('job_id', job.id).in('type', ['invoice', 'payment']).neq('status', 'void');
  const rows = (data ?? []) as Entry[];
  const invoices = rows.filter((r) => r.type === 'invoice' && !/-Contract$/i.test(r.document_number ?? ''));
  let invoice: Entry | null = null;
  for (const r of invoices) if (!invoice || newer(r, invoice)) invoice = r;
  const pays = rows.filter((r) => r.type === 'payment' && (r.occurred_on ?? '') >= BOOKS_START);
  return {
    invoice, invoices,
    paid: money(pays.reduce((s, p) => s + Number(p.amount), 0)),
    firstPay: pays.map((p) => p.occurred_on as string).sort()[0] ?? null,
    billed: pays.length > 0 || BILLED_STAGES.has(job.stage ?? ''),
  };
}

async function syncInvoice(ctx: Ctx, job: Job): Promise<{ entryId: string | null; result: Omit<Outcome, 'kind' | 'appId' | 'jobId'> | null }> {
  if (job.is_internal) return { entryId: null, result: null };
  const b = await billing(ctx, job);
  const inv = b.invoice;
  if (!inv) return { entryId: null, result: null };
  if (!b.billed) return { entryId: inv.id, result: null }; // a draft on unfinished work stays out of QuickBooks
  const lines = docLines(inv, job);
  const fp = await sha1({ amount: money(inv.amount), lines });
  let link = ctx.link('invoice', inv.id);

  // The app made a newer invoice row for the job: move the link, keep the QuickBooks invoice (and its payments).
  if (!link) {
    const older = b.invoices.map((r) => ctx.link('invoice', r.id)).find(Boolean);
    const voided = older ? null : await (async () => {
      const { data } = await ctx.admin.from('finance_entries').select('id').eq('job_id', job.id).eq('type', 'invoice');
      return ((data ?? []) as { id: string }[]).map((r) => ctx.link('invoice', r.id)).find(Boolean) ?? null;
    })();
    const prev = older ?? voided;
    if (prev) {
      await ctx.admin.from('qbo_links').update({ app_key: inv.id, app_ids: [inv.id] }).eq('company', COMPANY).eq('app_kind', 'invoice').eq('app_key', prev.app_key);
      ctx.links.delete(`invoice|${prev.app_key}`);
      link = { ...prev, app_key: inv.id, app_ids: [inv.id], app_fp: prev.app_fp ?? 'moved' };
      ctx.links.set(`invoice|${inv.id}`, link);
    }
  }
  if (link && link.app_fp === fp) return { entryId: inv.id, result: null };
  const qbo = await ctx.qbo();
  const itemId = itemFor(ctx, job);

  if (link) {
    if (link.app_fp == null) {
      await ctx.setFp('invoice', inv.id, fp);
      return { entryId: inv.id, result: null };
    }
    const cur = (await qbo.get(`invoice/${link.qbo_id}`)).Invoice as Record<string, any>;
    const body = { ...cur, Line: carryLineIds(qboLines(lines, itemId), cur.Line ?? []) };
    delete (body as Record<string, unknown>).TotalAmt;
    delete (body as Record<string, unknown>).Balance;
    const saved = (await qbo.post('invoice', body)).Invoice;
    await ctx.setFp('invoice', inv.id, fp, saved.SyncToken);
    return { entryId: inv.id, result: { ok: true, action: 'updated', qboId: saved.Id, message: `Invoice ${saved.DocNumber} now $${saved.TotalAmt}` } };
  }

  const customer = await ensureJobLinked(ctx, job);
  const docNumber = (job.job_number ?? '').slice(0, 21);
  const found = docNumber ? (await qbo.query(`select * from Invoice where DocNumber = '${esc(docNumber)}'`)) : [];
  if (found.length) {
    const same = found.find((f) => Math.abs(Number(f.TotalAmt) - money(inv.amount)) <= 0.005 && f.CustomerRef?.value === customer);
    if (!same) {
      throw new Error(`QuickBooks already has invoice ${docNumber} ($${found.map((f) => f.TotalAmt).join(', $')}) that does not match the app ($${money(inv.amount)}) — not created; fix or link it by hand.`);
    }
    await ctx.saveLink('invoice', inv.id, 'Invoice', same.Id, { sync_token: same.SyncToken, app_fp: fp });
    return { entryId: inv.id, result: { ok: true, action: 'linked', qboId: same.Id, message: `Linked to existing invoice ${docNumber}` } };
  }
  const date = [inv.occurred_on ?? inv.created_at.slice(0, 10), b.firstPay].filter(Boolean).sort()[0] as string;
  const created = (await qbo.post('invoice', {
    CustomerRef: { value: customer },
    TxnDate: date < BOOKS_START ? BOOKS_START : date,
    DocNumber: docNumber,
    PrivateNote: `DC Solar app · ${inv.id}`,
    Line: qboLines(lines, itemId),
  })).Invoice;
  await ctx.saveLink('invoice', inv.id, 'Invoice', created.Id, { sync_token: created.SyncToken, app_fp: fp });
  const paidNote = b.paid > 0 ? ` The app has $${b.paid} paid on this job — receive that payment in QuickBooks (match the bank deposit to it).` : '';
  return { entryId: inv.id, result: { ok: true, action: 'created', qboId: created.Id, message: `Invoice ${docNumber} $${created.TotalAmt}.${paidNote}` } };
}

// ------------------------------------------------------------------ actions

async function getJob(ctx: Ctx, id: string | null) {
  if (!id) return null;
  const { data } = await ctx.admin.from('jobs').select(JOB_COLS).eq('id', id).maybeSingle();
  return data as Job | null;
}
async function getEntry(ctx: Ctx, id: string) {
  const { data } = await ctx.admin.from('finance_entries').select(ENTRY_COLS).eq('id', id).maybeSingle();
  return data as Entry | null;
}

async function runJob(ctx: Ctx, job: Job, withDocs: boolean) {
  const results: Outcome[] = [];
  results.push(await unit(ctx, `job:${job.id}`, { kind: 'job', appId: job.id, jobId: job.id }, () => syncJob(ctx, job)));
  if (!withDocs || job.is_internal) return results;
  const { data } = await ctx.admin.from('finance_entries').select(ENTRY_COLS).eq('job_id', job.id).eq('type', 'estimate');
  for (const e of (data ?? []) as Entry[]) {
    if (e.status === 'void' && !ctx.link('estimate', e.id)) continue;
    results.push(await unit(ctx, `estimate:${e.id}`, { kind: 'estimate', appId: e.id, jobId: job.id }, () => syncEstimate(ctx, e, job)));
  }
  results.push(await runInvoice(ctx, job));
  return results;
}

async function runInvoice(ctx: Ctx, job: Job): Promise<Outcome> {
  let entryId: string | null = null;
  const o = await unit(ctx, `invoice-job:${job.id}`, { kind: 'invoice', appId: null, jobId: job.id }, async () => {
    const r = await syncInvoice(ctx, job);
    entryId = r.entryId;
    return r.result;
  });
  // unit() logged without the entry id; it is filled in for the status view when known.
  return { ...o, appId: entryId };
}

/** What a sweep would do — decided from the database alone (no QuickBooks calls). */
async function plan(ctx: Ctx) {
  const all = async <T>(table: string, cols: string, filter: (q: any) => any) => {
    const out: T[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await filter(ctx.admin.from(table).select(cols).eq('company', COMPANY)).range(from, from + 999);
      if (error) throw new Error(`${table}: ${error.message}`);
      out.push(...((data ?? []) as T[]));
      if ((data ?? []).length < 1000) return out;
    }
  };
  const jobs = (await all<Job>('jobs', JOB_COLS, (q) => q)).filter((j) => !j.is_internal);
  const entries = await all<Entry>('finance_entries', ENTRY_COLS, (q) => q.in('type', ['estimate', 'invoice', 'payment']));
  const jobById = new Map(jobs.map((j) => [j.id, j]));

  const jobsMissing = jobs.filter((j) => !ctx.link('project', j.id));
  const jobsRename = jobs.filter((j) => {
    const l = ctx.link('project', j.id);
    return l && l.app_fp !== `name:${projectName(j)}` && !(l.app_fp ?? '').startsWith('held:');
  });

  const estimatesMissing: Entry[] = [];
  const estimatesChanged: Entry[] = [];
  const estimatesVoided: Entry[] = [];
  for (const e of entries) {
    if (e.type !== 'estimate') continue;
    const l = ctx.link('estimate', e.id);
    if (e.status === 'void') { if (l) estimatesVoided.push(e); continue; }
    const job = e.job_id ? jobById.get(e.job_id) : null;
    if (!job) continue;
    if (!l) { estimatesMissing.push(e); continue; }
    if ((await sha1({ amount: money(e.amount), lines: docLines(e, job), expiry: e.document_meta?.valid_until ?? null })) !== l.app_fp) estimatesChanged.push(e);
  }

  const invoicesMissing: { job: Job; entry: Entry; paid: number }[] = [];
  const invoicesChanged: { job: Job; entry: Entry }[] = [];
  const byJob = new Map<string, Entry[]>();
  for (const e of entries) if (e.job_id && e.status !== 'void') byJob.set(e.job_id, [...(byJob.get(e.job_id) ?? []), e]);
  for (const job of jobs) {
    const rows = byJob.get(job.id) ?? [];
    let inv: Entry | null = null;
    for (const r of rows) if (r.type === 'invoice' && !/-Contract$/i.test(r.document_number ?? '') && (!inv || newer(r, inv))) inv = r;
    if (!inv) continue;
    const pays = rows.filter((r) => r.type === 'payment' && (r.occurred_on ?? '') >= BOOKS_START);
    if (!(pays.length > 0 || BILLED_STAGES.has(job.stage ?? ''))) continue;
    const l = ctx.link('invoice', inv.id);
    if (!l) invoicesMissing.push({ job, entry: inv, paid: money(pays.reduce((s, p) => s + Number(p.amount), 0)) });
    else if ((await sha1({ amount: money(inv.amount), lines: docLines(inv, job) })) !== l.app_fp) invoicesChanged.push({ job, entry: inv });
  }
  return { jobs, jobById, jobsMissing, jobsRename, estimatesMissing, estimatesChanged, estimatesVoided, invoicesMissing, invoicesChanged };
}

async function sweep(ctx: Ctx, opts: { dryRun: boolean; full: boolean; limit: number; only?: string[] }) {
  const p = await plan(ctx);
  const brief = (j: Job) => ({ id: j.id, job: j.job_number, name: j.name, stage: j.stage, customer: !!j.customer_id });
  const summary = {
    jobsMissing: p.jobsMissing.map(brief),
    jobsToCheck: p.jobsRename.length,
    estimatesMissing: p.estimatesMissing.map((e) => ({ id: e.id, doc: e.document_number, job: p.jobById.get(e.job_id!)?.job_number, amount: money(e.amount), status: e.status })),
    estimatesChanged: p.estimatesChanged.length,
    estimatesVoided: p.estimatesVoided.length,
    invoicesMissing: p.invoicesMissing.map((i) => ({ id: i.entry.id, job: i.job.job_number, stage: i.job.stage, amount: money(i.entry.amount), paid: i.paid, date: i.entry.occurred_on })),
    invoicesChanged: p.invoicesChanged.length,
  };
  if (opts.dryRun) return { dryRun: true, ...summary };

  // Hourly runs leave alone anything that failed within the last 6 hours (the nightly run retries all).
  const recentFail = new Set<string>();
  if (!opts.full) {
    const { data } = await ctx.admin.from('qbo_sync_log').select('kind, app_id, job_id, ok').gte('created_at', new Date(Date.now() - 6 * 3600 * 1000).toISOString()).eq('ok', false);
    for (const r of (data ?? []) as { kind: string; app_id: string | null; job_id: string | null }[]) recentFail.add(`${r.kind}:${r.app_id ?? r.job_id}`);
  }
  const want = (k: string) => !opts.only || opts.only.includes(k);
  const results: Outcome[] = [];
  let budget = opts.limit;
  const go = async (kind: string, id: string, fn: () => Promise<Outcome | Outcome[]>) => {
    if (budget <= 0 || recentFail.has(`${kind}:${id}`)) return;
    budget -= 1;
    const r = await fn();
    results.push(...(Array.isArray(r) ? r : [r]));
  };
  if (want('job')) for (const j of [...p.jobsMissing, ...p.jobsRename]) {
    await go('job', j.id, () => unit(ctx, `job:${j.id}`, { kind: 'job', appId: j.id, jobId: j.id }, () => syncJob(ctx, j)));
  }
  if (want('estimate')) for (const e of [...p.estimatesMissing, ...p.estimatesChanged, ...p.estimatesVoided]) {
    const job = e.job_id ? p.jobById.get(e.job_id) ?? null : null;
    await go('estimate', e.id, () => unit(ctx, `estimate:${e.id}`, { kind: 'estimate', appId: e.id, jobId: e.job_id }, () => syncEstimate(ctx, e, job)));
  }
  if (want('invoice')) for (const i of [...p.invoicesMissing, ...p.invoicesChanged]) {
    await go('invoice', i.job.id, () => runInvoice(ctx, i.job));
  }
  const counts: Record<string, number> = {};
  for (const r of results) counts[`${r.kind}:${r.action}`] = (counts[`${r.kind}:${r.action}`] ?? 0) + 1;
  return { counts, more: budget <= 0, results: results.filter((r) => r.action !== 'unchanged'), before: summary };
}

/** Per-job state for the app's QuickBooks screen. */
async function status(ctx: Ctx) {
  const p = await plan(ctx);
  const { data } = await ctx.admin.from('qbo_sync_log').select('kind, app_id, job_id, ok, action, message, created_at')
    .order('id', { ascending: false }).limit(300);
  const logs = (data ?? []) as { kind: string; app_id: string | null; job_id: string | null; ok: boolean; action: string; message: string | null; created_at: string }[];
  const lastByJob = new Map<string, (typeof logs)[number]>();
  for (const l of logs) if (l.job_id && !lastByJob.has(l.job_id)) lastByJob.set(l.job_id, l);
  const pendingJobs = new Set([
    ...p.jobsMissing.map((j) => j.id),
    ...p.estimatesMissing.map((e) => e.job_id!), ...p.estimatesChanged.map((e) => e.job_id!),
    ...p.invoicesMissing.map((i) => i.job.id), ...p.invoicesChanged.map((i) => i.job.id),
  ]);
  const jobs = p.jobs
    .map((j) => {
      const last = lastByJob.get(j.id);
      const linked = !!ctx.link('project', j.id);
      const state = last && !last.ok && last.action !== 'parent' && (pendingJobs.has(j.id) || !linked) ? 'error' : pendingJobs.has(j.id) ? 'pending' : 'linked';
      return {
        jobId: j.id, jobNumber: j.job_number, name: j.name, state, linked,
        message: last && !last.ok ? last.message : null, at: last?.created_at ?? null,
      };
    })
    .sort((a, b) => (b.jobNumber ?? '').localeCompare(a.jobNumber ?? ''));
  return {
    counts: { linked: jobs.filter((j) => j.state === 'linked').length, pending: jobs.filter((j) => j.state === 'pending').length, error: jobs.filter((j) => j.state === 'error').length },
    jobs,
    recent: logs.slice(0, 25),
  };
}

// ------------------------------------------------------------------ handler

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  const env = readEnv();
  if (typeof env === 'string') return json({ ok: false, error: env }, 500);
  const admin = createClient(env.supabaseUrl, env.serviceKey);

  const raw = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (raw.queueId != null) {
    const { data: taken } = await admin
      .from('qbo_sync_queue')
      .update({ taken_at: new Date().toISOString() })
      .eq('id', Number(raw.queueId))
      .is('taken_at', null)
      .gt('created_at', new Date(Date.now() - 3600 * 1000).toISOString())
      .select('payload');
    const payload = ((taken ?? [])[0] as { payload?: Record<string, unknown> } | undefined)?.payload;
    if (!payload) return json({ ok: true, skipped: 'no such open request' });
    const work = run(env, admin, payload).then((r) => r.text()).catch((e) => console.error('qbo-sync queue', e));
    if (typeof EdgeRuntime !== 'undefined') {
      EdgeRuntime.waitUntil(work);
      return json({ ok: true, accepted: true }, 202);
    }
    await work;
    return json({ ok: true });
  }
  {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: userData } = await admin.auth.getUser(jwt);
    const email = userData?.user?.email?.toLowerCase();
    if (!email) return json({ ok: false, error: 'Not signed in.' }, 401);
    const { data: employee } = await admin.from('employees').select('is_developer, role, company').eq('email', email).maybeSingle();
    const emp = employee as { is_developer?: boolean; role?: string; company?: string } | null;
    const role = emp?.is_developer ? 'owner' : emp?.role;
    if ((role !== 'owner' && role !== 'operator') || (emp?.company ?? COMPANY) !== COMPANY) {
      return json({ ok: false, error: 'Only an administrator can sync QuickBooks.' }, 403);
    }
  }

  return run(env, admin, raw);
});

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

async function run(env: Env, admin: SupabaseClient, body: Record<string, unknown>): Promise<Response> {
  const ctx = new Ctx(env, admin);
  try {
    await ctx.loadLinks();
    const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : null);
    switch (body.action) {
      case 'job': {
        const job = await getJob(ctx, str('jobId'));
        if (!job) return json({ ok: false, error: 'No such job.' }, 404);
        return json({ ok: true, results: await runJob(ctx, job, true) });
      }
      case 'estimate': {
        const id = str('entryId');
        const e = id ? await getEntry(ctx, id) : null;
        if (!e || e.type !== 'estimate') return json({ ok: true, skipped: 'not an estimate' });
        const job = await getJob(ctx, e.job_id);
        return json({ ok: true, result: await unit(ctx, `estimate:${e.id}`, { kind: 'estimate', appId: e.id, jobId: e.job_id }, () => syncEstimate(ctx, e, job)) });
      }
      case 'invoice': {
        let jobId = str('jobId');
        if (!jobId && str('entryId')) jobId = (await getEntry(ctx, str('entryId')!))?.job_id ?? null;
        const job = await getJob(ctx, jobId);
        if (!job) return json({ ok: true, skipped: 'no job' });
        return json({ ok: true, result: await runInvoice(ctx, job) });
      }
      case 'sweep': {
        const limit = Math.min(Math.max(Number(body.limit) || 60, 1), 200);
        const only = Array.isArray(body.only) ? (body.only as string[]) : undefined;
        // A dry run is free to anyone allowed in; a real sweep from the app is the "Sync all" button.
        return json({ ok: true, ...(await sweep(ctx, { dryRun: body.dryRun === true, full: body.full === true, limit, only })) });
      }
      case 'status':
        return json({ ok: true, ...(await status(ctx)) });
      default:
        return json({ ok: false, error: "action must be 'job', 'estimate', 'invoice', 'sweep' or 'status'." }, 400);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await log(ctx, { kind: String(body.action ?? 'sweep'), appId: null, jobId: null, ok: false, action: 'error', message }).catch(() => {});
    return json({ ok: false, error: message }, 500);
  }
}
