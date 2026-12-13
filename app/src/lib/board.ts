/**
 * The Boardroom (2026-12-13) — the data side. Owner / operator only (RLS:
 * is_company_admin; migration 2026-12-13_boardroom.sql). docs/BOARDROOM.md
 * explains the whole loop.
 *
 *   board_agents       the six seats (name, role, colour token, voice)
 *   board_briefings    one per agent per meeting date — WRITTEN BY the
 *                      weekday 5:45 AM "homework" Claude session through the
 *                      MCP connector (post_board_briefing); the app only reads
 *   board_memory       what Devon told the board to remember ('board' = all)
 *   board_meeting_log  his replies: memory saved / task made / question asked
 *   board_settings     the monthly cap on live follow-up questions
 *
 * Live follow-up questions go to the `assistant` edge function
 * ({ action: 'board' }), which enforces the cap, meters usage and logs the Q&A.
 *
 * Report-only: nothing here sends, pays or changes business data except a
 * task Devon creates himself (lib/tasks.ts).
 */

import type { Href } from 'expo-router';

import { colors } from '@/constants/theme';
import { readFunctionError } from '@/lib/artwork';
import { todayISO } from '@/lib/dates';
import { supabase } from '@/lib/supabase';
import { createTask } from '@/lib/tasks';

const COMPANY = 'dc-solar';
const TZ = 'America/Chicago';

export interface BoardAgent {
  key: string;
  display_name: string;
  role: string;
  brief: string;
  sort_order: number;
  color: string;
  voice_rate: number;
  voice_pitch: number;
  voice_name: string | null;
  enabled: boolean;
}

export type CardSeverity = 'info' | 'good' | 'warn' | 'urgent';

export interface BoardCardLink {
  kind: 'job' | 'customer' | 'lead' | 'route';
  id?: string;
  route?: string;
  label?: string;
}

export interface BoardCard {
  title: string;
  value?: string;
  detail?: string;
  severity: CardSeverity;
  link?: BoardCardLink;
}

export interface BoardBriefing {
  id: string;
  agent_key: string;
  meeting_date: string;
  headline: string;
  spoken_script: string;
  cards: BoardCard[];
  source: string;
  updated_at: string;
}

export type MemoryKind = 'preference' | 'instruction' | 'watch';
export type MemorySource = 'meeting' | 'manual' | 'claude';

export interface BoardMemory {
  id: string;
  agent_key: string;
  body: string;
  kind: MemoryKind;
  source: MemorySource;
  active: boolean;
  created_by: string | null;
  created_at: string;
}

export type Mutation = { ok: true } | { ok: false; message: string };

export const MEMORY_KINDS: { kind: MemoryKind; label: string }[] = [
  { kind: 'preference', label: 'Preference' },
  { kind: 'instruction', label: 'Instruction' },
  { kind: 'watch', label: 'Watch' },
];

/** The meeting is weekdays at 6:45 AM Central; the homework runs ~5:45 AM. */
export const MEETING_TIME_LABEL = '6:45 AM';
export const HOMEWORK_TIME_LABEL = '5:45 AM';

// ---------------------------------------------------------------- colours / dates

/** Seat colour from the stored token (an `accentCycle` hue name). Falls back to ocean. */
export function agentColors(token: string | null | undefined): { fg: string; bg: string } {
  const c = colors as unknown as Record<string, string>;
  const fg = token && c[token] ? c[token] : colors.ocean;
  const bg = token && c[`${token}Soft`] ? c[`${token}Soft`] : colors.skySoft;
  return { fg, bg };
}

export function initials(name: string): string {
  const parts = name.replace(/&/g, ' ').split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Today in Kansas City (YYYY-MM-DD); device date when Intl time zones are missing. */
export function todayCentral(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return todayISO();
  }
}

export function formatMeetingDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Where a card goes when tapped. */
export function cardHref(link: BoardCardLink | undefined): Href | null {
  if (!link) return null;
  if (link.kind === 'job' && link.id) return `/job/${link.id}` as Href;
  if (link.kind === 'customer' && link.id) return `/crm/${link.id}` as Href;
  if (link.kind === 'lead' && link.id) return `/leads/${link.id}` as Href;
  if (link.kind === 'route' && link.route?.startsWith('/')) return link.route as Href;
  return null;
}

function friendly(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  if (/relation .* does not exist|board_/i.test(raw) && /exist/i.test(raw)) return 'The Boardroom needs its database migration (2026-12-13_boardroom.sql).';
  if (/row-level security|policy|permission/i.test(raw)) return 'The Boardroom is for administrators.';
  return raw;
}

// ---------------------------------------------------------------- reads

export type BoardLoad =
  | {
      status: 'ok';
      agents: BoardAgent[];
      /** The date the shown briefings are from (today, or the latest earlier one). */
      date: string | null;
      isToday: boolean;
      briefings: Record<string, BoardBriefing>;
    }
  | { status: 'unavailable'; message: string };

export async function fetchBoard(today = todayCentral()): Promise<BoardLoad> {
  try {
    const [agentsRes, todayRes] = await Promise.all([
      supabase.from('board_agents').select('key, display_name, role, brief, sort_order, color, voice_rate, voice_pitch, voice_name, enabled').eq('company', COMPANY).order('sort_order'),
      supabase.from('board_briefings').select('id, agent_key, meeting_date, headline, spoken_script, cards, source, updated_at').eq('company', COMPANY).eq('meeting_date', today),
    ]);
    if (agentsRes.error) return { status: 'unavailable', message: friendly(agentsRes.error.message, 'Could not load the Boardroom.') };
    const agents = ((agentsRes.data ?? []) as BoardAgent[])
      .filter((a) => a.enabled)
      .map((a) => ({ ...a, voice_rate: Number(a.voice_rate) || 1, voice_pitch: Number(a.voice_pitch) || 1 }));
    let rows = (todayRes.data ?? []) as BoardBriefing[];
    let date: string | null = rows.length ? today : null;
    if (!rows.length) {
      const { data: last } = await supabase
        .from('board_briefings')
        .select('meeting_date')
        .eq('company', COMPANY)
        .lt('meeting_date', today)
        .order('meeting_date', { ascending: false })
        .limit(1);
      const prev = (last?.[0] as { meeting_date?: string } | undefined)?.meeting_date ?? null;
      if (prev) {
        const { data } = await supabase
          .from('board_briefings')
          .select('id, agent_key, meeting_date, headline, spoken_script, cards, source, updated_at')
          .eq('company', COMPANY)
          .eq('meeting_date', prev);
        rows = (data ?? []) as BoardBriefing[];
        date = prev;
      }
    }
    const briefings: Record<string, BoardBriefing> = {};
    for (const b of rows) briefings[b.agent_key] = { ...b, cards: Array.isArray(b.cards) ? b.cards : [] };
    return { status: 'ok', agents, date, isToday: date === today, briefings };
  } catch (e) {
    return { status: 'unavailable', message: friendly(e instanceof Error ? e.message : undefined, 'Could not load the Boardroom.') };
  }
}

export async function fetchMemory(agentKey?: string): Promise<{ status: 'ok'; memories: BoardMemory[] } | { status: 'unavailable' }> {
  try {
    let q = supabase.from('board_memory').select('id, agent_key, body, kind, source, active, created_by, created_at').eq('company', COMPANY).eq('active', true);
    if (agentKey) q = q.eq('agent_key', agentKey);
    const { data, error } = await q.order('created_at', { ascending: false });
    if (error) return { status: 'unavailable' };
    return { status: 'ok', memories: (data ?? []) as BoardMemory[] };
  } catch {
    return { status: 'unavailable' };
  }
}

// ---------------------------------------------------------------- memory writes

export async function saveMemory(input: { agentKey: string; body: string; kind: MemoryKind; source: MemorySource }): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const body = input.body.trim();
  if (!body) return { ok: false, message: 'Say or type something to remember.' };
  try {
    const { data, error } = await supabase
      .from('board_memory')
      .insert({ company: COMPANY, agent_key: input.agentKey, body: body.slice(0, 2000), kind: input.kind, source: input.source })
      .select('id')
      .single();
    if (error) return { ok: false, message: friendly(error.message, 'Could not save that memory.') };
    return { ok: true, id: (data as { id: string }).id };
  } catch (e) {
    return { ok: false, message: friendly(e instanceof Error ? e.message : undefined, 'Could not save that memory.') };
  }
}

export async function updateMemory(id: string, patch: { body?: string; kind?: MemoryKind }): Promise<Mutation> {
  const next: Record<string, unknown> = {};
  if (patch.body !== undefined) {
    const b = patch.body.trim();
    if (!b) return { ok: false, message: 'A memory cannot be empty — delete it instead.' };
    next.body = b.slice(0, 2000);
  }
  if (patch.kind) next.kind = patch.kind;
  try {
    const { error } = await supabase.from('board_memory').update(next).eq('id', id);
    if (error) return { ok: false, message: friendly(error.message, 'Could not update that memory.') };
    return { ok: true };
  } catch (e) {
    return { ok: false, message: friendly(e instanceof Error ? e.message : undefined, 'Could not update that memory.') };
  }
}

export async function deleteMemory(id: string): Promise<Mutation> {
  try {
    const { error } = await supabase.from('board_memory').delete().eq('id', id);
    if (error) return { ok: false, message: friendly(error.message, 'Could not delete that memory.') };
    return { ok: true };
  } catch (e) {
    return { ok: false, message: friendly(e instanceof Error ? e.message : undefined, 'Could not delete that memory.') };
  }
}

// ---------------------------------------------------------------- replies

async function logReply(row: {
  agentKey: string;
  transcript: string;
  outcome: 'memory' | 'task';
  memoryId?: string | null;
  taskTitle?: string | null;
  meetingDate?: string;
}): Promise<void> {
  try {
    await supabase.from('board_meeting_log').insert({
      company: COMPANY,
      meeting_date: row.meetingDate ?? todayCentral(),
      agent_key: row.agentKey,
      reply_transcript: row.transcript.slice(0, 4000),
      outcome: row.outcome,
      memory_id: row.memoryId ?? null,
      task_title: row.taskTitle ?? null,
    });
  } catch {
    // The memory / task itself is what matters; the log is for the homework.
  }
}

/** A reply kept as a memory ('board' or one agent) + logged for tomorrow's homework. */
export async function replyAsMemory(input: { agentKey: string; text: string; kind: MemoryKind; source: MemorySource; meetingDate?: string }): Promise<Mutation> {
  const r = await saveMemory({ agentKey: input.agentKey, body: input.text, kind: input.kind, source: input.source });
  if (!r.ok) return r;
  await logReply({ agentKey: input.agentKey, transcript: input.text, outcome: 'memory', memoryId: r.id, meetingDate: input.meetingDate });
  return { ok: true };
}

/** A reply made into a task (lib/tasks.ts, under his own RLS) + logged. */
export async function replyAsTask(input: { agentKey: string; agentName: string; text: string; meetingDate?: string }): Promise<Mutation> {
  const text = input.text.trim();
  if (!text) return { ok: false, message: 'Say or type the task first.' };
  const title = text.length > 120 ? `${text.slice(0, 117).trimEnd()}…` : text;
  const r = await createTask({ title, notes: `From the Boardroom (${input.agentName}):\n${text}` });
  if (!r.ok) return r;
  await logReply({ agentKey: input.agentKey, transcript: text, outcome: 'task', taskTitle: title, meetingDate: input.meetingDate });
  return { ok: true };
}

// ---------------------------------------------------------------- live questions

export interface BoardAnswer {
  ok: boolean;
  answer: string;
  notConfigured?: boolean;
  capped?: boolean;
  spentThisMonth?: number | null;
  monthlyCap?: number | null;
}

/** Ask one agent a follow-up. Always resolves with something speakable. */
export async function askBoard(input: { agentKey: string; text: string; meetingDate?: string | null }): Promise<BoardAnswer> {
  try {
    const { data, error } = await supabase.functions.invoke('assistant', {
      body: { action: 'board', agent: input.agentKey, text: input.text, meetingDate: input.meetingDate ?? null },
    });
    if (error) {
      const message = (await readFunctionError(error)) ?? '';
      if (/not found|404|Failed to send/i.test(message)) return { ok: false, answer: 'Live questions are not set up on the server yet.', notConfigured: true };
      return { ok: false, answer: message || 'I could not reach the board just now. Check the connection and try again.' };
    }
    const d = (data ?? {}) as Record<string, unknown>;
    return {
      ok: d.ok === true,
      answer: typeof d.answer === 'string' && d.answer ? d.answer : 'No answer came back.',
      notConfigured: d.notConfigured === true,
      capped: d.capped === true,
      spentThisMonth: typeof d.spentThisMonth === 'number' ? d.spentThisMonth : null,
      monthlyCap: typeof d.monthlyCap === 'number' ? d.monthlyCap : null,
    };
  } catch {
    return { ok: false, answer: 'I could not reach the board just now. Check the connection and try again.' };
  }
}

export interface BoardStatus {
  configured: boolean;
  model: string | null;
  spentThisMonth: number | null;
  monthlyCap: number | null;
}

export async function fetchBoardStatus(): Promise<BoardStatus | null> {
  try {
    const { data, error } = await supabase.functions.invoke('assistant', { body: { action: 'status' } });
    if (error) return null;
    const d = (data ?? {}) as Record<string, unknown>;
    return {
      configured: d.configured === true,
      model: typeof d.model === 'string' ? d.model : null,
      spentThisMonth: typeof d.spentThisMonth === 'number' ? d.spentThisMonth : null,
      monthlyCap: typeof d.monthlyCap === 'number' ? d.monthlyCap : null,
    };
  } catch {
    return null;
  }
}

export async function setMonthlyCap(usd: number): Promise<Mutation> {
  if (!Number.isFinite(usd) || usd < 0 || usd > 1000) return { ok: false, message: 'Pick a cap between $0 and $1,000.' };
  try {
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase
      .from('board_settings')
      .update({ monthly_question_cap_usd: Math.round(usd * 100) / 100, updated_by: u?.user?.email?.toLowerCase() ?? null, updated_at: new Date().toISOString() })
      .eq('company', COMPANY);
    if (error) return { ok: false, message: friendly(error.message, 'Could not save the cap.') };
    return { ok: true };
  } catch (e) {
    return { ok: false, message: friendly(e instanceof Error ? e.message : undefined, 'Could not save the cap.') };
  }
}

/** Split a spoken script into sentences, so pause / resume work at a sentence. */
export function sentencesOf(script: string): string[] {
  // Split after . ! ? (plus closing quotes) when a space and a capital / digit follow,
  // so "$12,400.50" and "DC-26045" stay whole.
  return script
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/([.!?]+["')\]]*) (?=[A-Z0-9"'])/g, '$1\u0000')
    .split('\u0000')
    .map((s) => s.trim())
    .filter(Boolean);
}
