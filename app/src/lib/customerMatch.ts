/**
 * "Is this lead somebody we already have?" (2026-12-29, Devon). Pure: the
 * convert box (`ConvertLeadSheet`) hands it the lead and the customer list.
 *
 * Strongest reason first — phone, email, name, address. A shared address or
 * name can be two people, so nothing here links anybody by itself; it only
 * decides who is offered.
 */

interface Person {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
}

export interface CustomerMatch<T> {
  customer: T;
  /** "Same phone and name" */
  reason: string;
  score: number;
}

/** The last ten digits, or null when there are not ten. */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/[^0-9]/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function words(raw: string | null | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const SHORT: Record<string, string> = {
  avenue: 'ave', street: 'st', road: 'rd', drive: 'dr', lane: 'ln', court: 'ct', circle: 'cir',
  boulevard: 'blvd', terrace: 'ter', place: 'pl', parkway: 'pkwy', highway: 'hwy', trail: 'trl',
  north: 'n', south: 's', east: 'e', west: 'w',
};

/** "7244 Madison Avenue, Kansas City" → "7244 madison ave". Null without a house number. */
export function streetKey(address: string | null | undefined): string | null {
  const line = words((address ?? '').split(',')[0]);
  if (!/^\d+ [a-z0-9]/.test(line)) return null;
  return line.split(' ').map((w) => SHORT[w] ?? w).join(' ');
}

const same = (a: string | null, b: string | null) => a !== null && a !== '' && a === b;

export function matchCustomers<T extends Person>(lead: Person, customers: T[], limit = 3): CustomerMatch<T>[] {
  const phone = phoneKey(lead.phone);
  const email = lead.email?.trim().toLowerCase() || null;
  const name = words(lead.name);
  const street = streetKey(lead.address);
  const out: CustomerMatch<T>[] = [];
  for (const customer of customers) {
    const why: string[] = [];
    let score = 0;
    if (same(phone, phoneKey(customer.phone))) {
      why.push('phone');
      score += 8;
    }
    if (same(email, customer.email?.trim().toLowerCase() || null)) {
      why.push('email');
      score += 4;
    }
    if (same(name, words(customer.name))) {
      why.push('name');
      score += 2;
    }
    if (same(street, streetKey(customer.address))) {
      why.push('address');
      score += 1;
    }
    if (score === 0) continue;
    const list = why.length > 1 ? `${why.slice(0, -1).join(', ')} and ${why[why.length - 1]}` : why[0];
    out.push({ customer, reason: `Same ${list}`, score });
  }
  return out.sort((a, b) => b.score - a.score || a.customer.name.localeCompare(b.customer.name)).slice(0, limit);
}

/** The search box: name, business, email, address or phone digits. */
export function searchCustomers<T extends Person & { business_name?: string | null }>(
  query: string,
  customers: T[],
  limit = 6,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const digits = q.replace(/[^0-9]/g, '');
  return customers
    .filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.business_name?.toLowerCase().includes(q) ||
        c.email?.toLowerCase().includes(q) ||
        c.address?.toLowerCase().includes(q) ||
        (digits.length >= 3 && (c.phone ?? '').replace(/[^0-9]/g, '').includes(digits)),
    )
    .slice(0, limit);
}
