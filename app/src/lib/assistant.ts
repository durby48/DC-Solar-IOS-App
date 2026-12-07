/**
 * UNUSED SINCE THE 2026-12-07 REWORK — nothing in the app calls the functions
 * below (only the `AssistantContext` type is still imported). Jarvis now hands
 * off to the Claude app (lib/claudeHandoff.ts) and never calls the `assistant`
 * edge function, which needs an Anthropic API key the owner will not add.
 * Kept for reference; do not wire it back in without that decision.
 *
 * The assistant ("Jarvis", build 43, 2026-12-07) — the data side.
 *
 * Talks to the `assistant` edge function (admins only; Anthropic Messages API
 * with tool use) and reads the owner-only conversation tables
 * (assistant_threads / assistant_messages / assistant_actions).
 *
 * THE ASSISTANT NEVER WRITES BUSINESS DATA. It proposes; the person confirms a
 * card; `executeAction` here runs the confirmed action through the SAME lib
 * functions the screens use (sendSms, createTask, addCustomerNote,
 * createLeadAppointment, addJobScheduleDate, insertDocumentEntry) under the
 * signed-in person's own RLS, then marks the action row done / failed.
 */

import { readFunctionError } from '@/lib/artwork';
import { sendSms } from '@/lib/comms';
import { addCustomerNote } from '@/lib/crm';
import { addJobScheduleDate } from '@/lib/data';
import { todayISO } from '@/lib/dates';
import { insertDocumentEntry, nextDocumentNumber, type LineItem } from '@/lib/documents';
import { createLeadAppointment, type AppointmentKind } from '@/lib/leadAppointments';
import { supabase } from '@/lib/supabase';
import { createTask } from '@/lib/tasks';

export type ActionKind =
  | 'send_text'
  | 'create_task'
  | 'add_note'
  | 'add_appointment'
  | 'schedule_job_day'
  | 'create_estimate_draft';

export type ActionStatus = 'proposed' | 'done' | 'dismissed' | 'failed';

export interface AssistantAction {
  id: string;
  kind: ActionKind;
  params: Record<string, unknown>;
  summary: string;
  status: ActionStatus;
  result?: Record<string, unknown> | null;
  message_id?: string | null;
}

export interface AssistantDraft {
  kind: string;
  title: string;
  body: string;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  drafts: AssistantDraft[];
  actions: AssistantAction[];
  created_at: string;
}

export interface AssistantThread {
  id: string;
  title: string | null;
  updated_at: string;
}

/** What the person has open, so "this customer" means something. */
export interface AssistantContext {
  route?: string;
  customerId?: string | null;
  leadId?: string | null;
  jobId?: string | null;
}

export type ChatResult =
  | {
      ok: true;
      threadId: string;
      messageId: string;
      reply: string;
      drafts: AssistantDraft[];
      actions: AssistantAction[];
    }
  | { ok: false; message: string; notConfigured?: boolean };

export const ACTION_LABEL: Record<ActionKind, string> = {
  send_text: 'Send text',
  create_task: 'Add task',
  add_note: 'Save note',
  add_appointment: 'Book appointment',
  schedule_job_day: 'Schedule day',
  create_estimate_draft: 'Create draft estimate',
};

export const ACTION_ICON: Record<ActionKind, string> = {
  send_text: 'chatbubble-ellipses',
  create_task: 'checkbox',
  add_note: 'document-text',
  add_appointment: 'calendar',
  schedule_job_day: 'construct',
  create_estimate_draft: 'calculator',
};

export async function assistantStatus(): Promise<{ configured: boolean; model: string | null } | null> {
  try {
    const { data, error } = await supabase.functions.invoke('assistant', { body: { action: 'status' } });
    if (error) return null;
    const d = data as { configured?: boolean; model?: string };
    return { configured: d?.configured === true, model: d?.model ?? null };
  } catch {
    return null;
  }
}

export async function sendToAssistant(input: {
  text: string;
  threadId: string | null;
  context?: AssistantContext | null;
}): Promise<ChatResult> {
  try {
    const { data, error } = await supabase.functions.invoke('assistant', {
      body: { action: 'chat', text: input.text, threadId: input.threadId, context: input.context ?? null },
    });
    if (error) {
      const message = (await readFunctionError(error)) ?? 'The assistant did not answer. Check the connection and try again.';
      return { ok: false, message, notConfigured: /not set up|ANTHROPIC_API_KEY/i.test(message) };
    }
    const d = data as {
      ok?: boolean;
      error?: string;
      threadId?: string;
      messageId?: string;
      reply?: string;
      drafts?: AssistantDraft[];
      actions?: AssistantAction[];
    };
    if (!d?.ok || !d.threadId) return { ok: false, message: d?.error ?? 'The assistant did not answer.' };
    return {
      ok: true,
      threadId: d.threadId,
      messageId: d.messageId ?? '',
      reply: d.reply ?? '',
      drafts: d.drafts ?? [],
      actions: (d.actions ?? []).map((a) => ({ ...a, status: a.status ?? 'proposed' })),
    };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'The assistant did not answer.' };
  }
}

export async function fetchAssistantThreads(limit = 30): Promise<AssistantThread[]> {
  const { data } = await supabase
    .from('assistant_threads')
    .select('id, title, updated_at')
    .order('updated_at', { ascending: false })
    .limit(limit);
  return (data ?? []) as AssistantThread[];
}

export async function fetchThreadMessages(threadId: string): Promise<AssistantMessage[]> {
  const [{ data: msgs }, { data: acts }] = await Promise.all([
    supabase
      .from('assistant_messages')
      .select('id, role, content, extras, created_at')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true })
      .limit(200),
    supabase
      .from('assistant_actions')
      .select('id, kind, params, summary, status, result, message_id')
      .eq('thread_id', threadId)
      .order('created_at', { ascending: true }),
  ]);
  const actions = (acts ?? []) as AssistantAction[];
  return ((msgs ?? []) as { id: string; role: 'user' | 'assistant'; content: string; extras: { drafts?: AssistantDraft[] } | null; created_at: string }[]).map(
    (m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      drafts: m.extras?.drafts ?? [],
      actions: actions.filter((a) => a.message_id === m.id),
      created_at: m.created_at,
    }),
  );
}

export async function deleteThread(id: string): Promise<boolean> {
  const { error } = await supabase.from('assistant_threads').delete().eq('id', id);
  return !error;
}

async function markAction(id: string, status: ActionStatus, result: Record<string, unknown> | null) {
  await supabase
    .from('assistant_actions')
    .update({ status, result, decided_at: new Date().toISOString() })
    .eq('id', id);
}

export async function dismissAction(action: AssistantAction): Promise<void> {
  await markAction(action.id, 'dismissed', null);
}

const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

export type ExecuteResult = { ok: true; result: Record<string, unknown> } | { ok: false; message: string };

/** Run a CONFIRMED action with the app's own functions, then record the outcome. */
export async function executeAction(action: AssistantAction): Promise<ExecuteResult> {
  const p = action.params;
  let out: ExecuteResult;
  try {
    switch (action.kind) {
      case 'send_text': {
        const r = await sendSms({ customerId: s(p.customerId) ?? undefined, leadId: s(p.leadId) ?? undefined, body: String(p.body ?? '') });
        out = r.ok ? { ok: true, result: { messageId: r.messageId } } : { ok: false, message: r.message };
        break;
      }
      case 'create_task': {
        const r = await createTask({
          title: String(p.title ?? ''),
          dueAt: s(p.dueAt),
          assignedTo: s(p.assignedTo),
          notes: s(p.notes),
          customerId: s(p.customerId),
          leadId: s(p.leadId),
          jobId: s(p.jobId),
        });
        out = r.ok ? { ok: true, result: {} } : { ok: false, message: r.message };
        break;
      }
      case 'add_note': {
        const r = await addCustomerNote({ customerId: s(p.customerId), leadId: s(p.leadId), jobId: s(p.jobId), body: String(p.body ?? '') });
        out = r.ok ? { ok: true, result: {} } : { ok: false, message: r.message };
        break;
      }
      case 'add_appointment': {
        const r = await createLeadAppointment({
          leadId: String(p.leadId ?? ''),
          kind: String(p.kind ?? 'site_visit') as AppointmentKind,
          date: String(p.date ?? ''),
          time: s(p.time),
          assignedTo: s(p.assignedTo),
          note: s(p.note),
        });
        out = r.ok ? { ok: true, result: {} } : { ok: false, message: r.message };
        break;
      }
      case 'schedule_job_day': {
        const r = await addJobScheduleDate({ jobId: String(p.jobId ?? ''), workDate: String(p.date ?? ''), startTime: s(p.time), note: s(p.note) });
        out = r.ok ? { ok: true, result: { jobId: p.jobId } } : { ok: false, message: r.message };
        break;
      }
      case 'create_estimate_draft': {
        const jobId = String(p.jobId ?? '');
        const lineItems = (Array.isArray(p.lineItems) ? p.lineItems : []) as LineItem[];
        const total = lineItems.reduce((t, li) => t + (Number(li.qty) || 0) * (Number(li.rate) || 0), 0);
        const documentNumber = await nextDocumentNumber(jobId, String(p.jobNumber ?? 'DC'), 'estimate');
        const r = await insertDocumentEntry({
          type: 'estimate',
          amount: Math.round(total * 100) / 100,
          counterparty: String(p.counterparty ?? 'Customer'),
          description: 'Drafted by the assistant',
          occurredOn: todayISO(),
          jobId,
          customerId: s(p.customerId),
          documentNumber,
          documentPath: null,
          lineItems,
          notes: s(p.notes),
          // No PDF yet: the builder offers to make one.
          documentMeta: { valid_until: s(p.validUntil), pdf_state: 'stale' },
        });
        out = r.ok ? { ok: true, result: { entryId: r.id, jobId, documentNumber } } : { ok: false, message: r.message };
        break;
      }
      default:
        out = { ok: false, message: 'This app version does not know that action.' };
    }
  } catch (e) {
    out = { ok: false, message: e instanceof Error ? e.message : 'That did not work.' };
  }
  await markAction(action.id, out.ok ? 'done' : 'failed', out.ok ? out.result : { error: out.message }).catch(() => {});
  return out;
}
