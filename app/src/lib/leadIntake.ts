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

/** One line of the form: a question with its answer, or a line on its own. */
export interface IntakeLine {
  question: string | null;
  text: string;
  /** Their own words, as opposed to a heading or a detail the ad added. */
  theirs: boolean;
}

/** Labels the form or the ad fills in; the person never answered these. */
const FORM_DETAILS = new Set(['list', 'campaign', 'ad', 'ad set', 'adset', 'form', 'platform', 'possible repeat']);

/** "Facebook · New Install inquiry · Dec 28, 2026": every web form starts this way. */
export function isInquiry(notes: string | null | undefined): boolean {
  return /^[^\n]* inquiry\b/i.test(notes ?? '');
}

/** The form line by line, in the order it was filled out. */
export function intakeLines(notes: string | null | undefined): IntakeLine[] {
  const lines: IntakeLine[] = [];
  let inMessage = false;
  for (const line of (notes ?? '').split(/\r?\n/)) {
    // "Message: List: New install" — the outer label is only a wrapper.
    const s = line.trim().replace(/^Message:\s*(?=[^:]{1,200}:\s+\S)/, '');
    if (!s) continue;
    const pair = /^([^:]{1,200}):\s+(\S.*)$/.exec(s);
    if (pair) {
      const question = tidy(pair[1]);
      if (question === 'Message') inMessage = true;
      lines.push({ question, text: tidyAnswer(pair[2]), theirs: !FORM_DETAILS.has(question.toLowerCase()) });
    } else {
      // A message can run over several lines; the rest of it is still theirs.
      lines.push({ question: null, text: s, theirs: inMessage });
    }
  }
  return lines;
}

export function parseIntake(notes: string | null | undefined): {
  answers: (IntakeAnswer & { theirs: boolean })[];
  text: string[];
} {
  const answers: (IntakeAnswer & { theirs: boolean })[] = [];
  const text: string[] = [];
  for (const { question, text: t, theirs } of intakeLines(notes)) {
    if (question) answers.push({ question, answer: t, theirs });
    else text.push(t);
  }
  return { answers, text };
}
