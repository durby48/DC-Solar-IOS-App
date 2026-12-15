/**
 * Proposal numbers: SP-YY### (2026-12-14), the smallest free number this
 * year — the same gap-filling rule as job numbers (`nextJobNumberFrom` in
 * lib/jobs.ts). Pure; the caller reads the existing numbers.
 */

export function proposalYear(today: Date = new Date()): string {
  return String(today.getFullYear() % 100).padStart(2, '0');
}

export function nextProposalNumberFrom(existing: readonly (string | null | undefined)[], today: Date = new Date()): string {
  const yy = proposalYear(today);
  const pattern = new RegExp(`^SP-${yy}(\\d{3,})$`, 'i');
  const used = new Set<number>();
  for (const value of existing) {
    const m = pattern.exec((value ?? '').trim());
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n >= 1) used.add(n);
  }
  for (let n = 1; n <= 999; n++) {
    if (!used.has(n)) return `SP-${yy}${String(n).padStart(3, '0')}`;
  }
  let n = 1000;
  while (used.has(n)) n++;
  return `SP-${yy}${n}`;
}
