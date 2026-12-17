/**
 * HR forms (2026-12-17): surveys and reviews the office sends the crew.
 * Tables: hr_forms, hr_form_recipients (supabase/migrations/2026-12-17_hr_forms.sql).
 *
 * WHO SEES WHAT is RLS, not this file: a recipient reads only the forms sent
 * to them and their own row; the people on `hr_form_viewers` (not every
 * admin: an operator must not read the crew's wage answers) read everyone's.
 * Answers are saved only through the `submit_hr_form` RPC, which checks the
 * caller is a recipient of an open form and keeps only answers to real
 * questions. Every function here degrades gracefully and never throws.
 */

import { supabase } from '@/lib/supabase';

export type QuestionKind = 'text' | 'long' | 'scale' | 'money' | 'note';

export interface FormQuestion {
  id: string;
  kind: QuestionKind;
  label: string;
  help?: string;
  required?: boolean;
  /** Scale end labels ("Not at all" / "Loved it"). */
  low?: string;
  high?: string;
}

export interface HrForm {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  intro: string | null;
  questions: FormQuestion[];
  sort_order: number;
  is_open: boolean;
  created_at: string;
}

export type Answers = Record<string, string | number>;

export interface FormRecipient {
  id: string;
  form_id: string;
  email: string;
  display_name: string | null;
  answers: Answers | null;
  submitted_at: string | null;
  assigned_at: string;
}

export interface MyForm {
  form: HrForm;
  mine: FormRecipient;
}

export type Loaded<T> = { status: 'ok'; data: T } | { status: 'unavailable' };

function asForm(row: Record<string, unknown>): HrForm {
  return {
    ...(row as unknown as HrForm),
    questions: Array.isArray(row.questions) ? (row.questions as FormQuestion[]) : [],
  };
}

/** The forms sent to me, in order, each with my own row (status + answers). */
export async function fetchMyForms(email: string): Promise<Loaded<MyForm[]>> {
  try {
    const me = email.toLowerCase().trim();
    const { data, error } = await supabase
      .from('hr_form_recipients')
      .select('*, hr_forms(*)')
      .eq('email', me);
    if (error || !data) return { status: 'unavailable' };
    const list = (data as Record<string, unknown>[])
      .filter((row) => row.hr_forms)
      .map((row) => {
        const { hr_forms: formRow, ...mine } = row;
        return { form: asForm(formRow as Record<string, unknown>), mine: mine as unknown as FormRecipient };
      })
      .sort((a, b) => a.form.sort_order - b.form.sort_order);
    return { status: 'ok', data: list };
  } catch {
    return { status: 'unavailable' };
  }
}

/** One form (RLS: only if it was sent to me, or I am a viewer). */
export async function fetchForm(id: string): Promise<HrForm | null> {
  try {
    const { data, error } = await supabase.from('hr_forms').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return asForm(data as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** Save my answers. Returns an error message the screen can show, or null. */
export async function submitForm(formId: string, answers: Answers): Promise<string | null> {
  try {
    const { error } = await supabase.rpc('submit_hr_form', { p_form: formId, p_answers: answers });
    if (!error) return null;
    // The RPC's own messages are written for people ("please answer: …").
    return error.message || 'Could not save your answers. Try again.';
  } catch {
    return 'Could not save your answers. Check your signal and try again.';
  }
}

/** Am I on the results list? (Devon and Isaiah.) */
export async function canViewResults(): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc('hr_forms_can_view');
    return !error && data === true;
  } catch {
    return false;
  }
}

export interface FormResults {
  form: HrForm;
  recipients: FormRecipient[];
}

/** Every form with everyone's rows (viewers only; RLS returns nothing to others). */
export async function fetchAllResults(): Promise<Loaded<FormResults[]>> {
  try {
    const [{ data: forms, error: e1 }, { data: rows, error: e2 }] = await Promise.all([
      supabase.from('hr_forms').select('*').order('sort_order'),
      supabase.from('hr_form_recipients').select('*').order('display_name'),
    ]);
    if (e1 || e2 || !forms || !rows) return { status: 'unavailable' };
    const all = rows as unknown as FormRecipient[];
    return {
      status: 'ok',
      data: (forms as Record<string, unknown>[]).map((f) => {
        const form = asForm(f);
        return { form, recipients: all.filter((r) => r.form_id === form.id) };
      }),
    };
  } catch {
    return { status: 'unavailable' };
  }
}

/** The questions that take an answer (notes are text on the form, not questions). */
export function askedQuestions(form: HrForm): FormQuestion[] {
  return form.questions.filter((q) => q.kind !== 'note');
}

export function formatAnswer(q: FormQuestion, value: string | number | undefined): string {
  if (value === undefined || value === null || value === '') return '—';
  if (q.kind === 'scale') return `${value} / 10`;
  if (q.kind === 'money') {
    const n = Number(value);
    return Number.isFinite(n) ? `$${n.toFixed(2)} / hr` : String(value);
  }
  return String(value);
}

/** Average of a scale or money question across submitted answers, or null. */
export function averageOf(q: FormQuestion, recipients: FormRecipient[]): number | null {
  const nums = recipients
    .map((r) => Number(r.answers?.[q.id]))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/**
 * The whole form's results as plain text: for the Share sheet, so the results
 * can be handed to an agent (the Christmas post, a review summary) or saved.
 */
export function resultsAsText({ form, recipients }: FormResults): string {
  const done = recipients.filter((r) => r.submitted_at);
  const waiting = recipients.filter((r) => !r.submitted_at);
  const lines: string[] = [
    `# ${form.title}`,
    `Completed ${done.length} of ${recipients.length}.`,
  ];
  if (waiting.length) lines.push(`Still waiting on: ${waiting.map((r) => r.display_name ?? r.email).join(', ')}.`);
  for (const r of done) {
    lines.push('', `## ${r.display_name ?? r.email}`);
    for (const q of askedQuestions(form)) {
      lines.push(`- ${q.label}`, `  ${formatAnswer(q, r.answers?.[q.id])}`);
    }
  }
  return lines.join('\n');
}
