/**
 * A lead's intake form, read back out of `leads.notes` (2026-12-28).
 *
 * The website and Facebook intakes write the whole form into the notes as
 * "Question: answer" lines, with Facebook's answers in its own wire format
 * ("within_3_months"). The CRM shows them as question / answer pairs; a line
 * that is not a pair (a typed note, a heading) is kept as plain text, so
 * nothing on the lead is ever hidden by the parsing.
 */
export interface IntakeAnswer {
  question: string;
  answer: string;
}

function tidy(raw: string): string {
  const s = raw.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Emails and links keep their underscores. */
function tidyAnswer(raw: string): string {
  return /@|:\/\/|www\./.test(raw) ? raw.trim() : tidy(raw);
}

export function parseIntake(notes: string | null | undefined): { answers: IntakeAnswer[]; text: string[] } {
  const answers: IntakeAnswer[] = [];
  const text: string[] = [];
  for (const line of (notes ?? '').split(/\r?\n/)) {
    // "Message: List: New install" — the outer label is only a wrapper.
    const s = line.trim().replace(/^Message:\s*(?=[^:]{1,120}:\s*\S)/, '');
    if (!s) continue;
    const pair = /^([^:]{1,120}):\s+(\S.*)$/.exec(s);
    if (pair) answers.push({ question: tidy(pair[1]), answer: tidyAnswer(pair[2]) });
    else text.push(s);
  }
  return { answers, text };
}
