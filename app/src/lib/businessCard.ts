import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform, Share } from 'react-native';

import { formatPhone } from '@/lib/comms';
import { COMPANY_EMAIL, COMPANY_LEGAL_NAME, COMPANY_LOCATION, COMPANY_PHONE, COMPANY_WEBSITE } from '@/lib/company';
import { CONTACT_PHOTO_JPEG_BASE64 } from '@/lib/contactPhoto';
import type { RoleInfo } from '@/lib/role';

/**
 * The digital business card (2026-12-09, Devon: "a digital business card that
 * I can quickly share from the app when needed"). Screen: `app/my-card.tsx`.
 *
 * Phone-to-phone tapping is Apple's NameDrop, which no app can start — Devon
 * set his iPhone's own "My Card" for that. This is the in-app card for every
 * other moment: a QR code the other person scans with their camera ("Add to
 * Contacts"), or a .vcf contact file sent through the share sheet (AirDrop,
 * Messages, Mail), or the same details as plain text.
 *
 * Every employee gets their own card, filled from what the app already knows
 * (name, role, their DC Solar number from `my_phone_line()`, a @dcsolarkc.com
 * login email), with company details for the rest. Edits are saved ON THIS
 * DEVICE ONLY (AsyncStorage, keyed by login email): nothing here writes to
 * Supabase, and nothing about the person scanning comes back to us.
 *
 * The QR carries the vCard itself, not a link, so it works on a roof with no
 * signal. It leaves the photo out (a QR holds ~2 KB); the shared .vcf file
 * includes the logo as the contact photo.
 */

export interface BusinessCard {
  name: string;
  title: string;
  company: string;
  /** Main number — their DC Solar line, or the office. */
  phone: string;
  /** Optional second number (a personal cell). */
  cell: string;
  email: string;
  website: string;
  location: string;
}

export const CARD_FIELDS: { key: keyof BusinessCard; label: string; placeholder: string; keyboard?: 'phone-pad' | 'email-address' | 'url' }[] = [
  { key: 'name', label: 'Name', placeholder: 'Your name' },
  { key: 'title', label: 'Title', placeholder: 'Owner, Solar Specialist…' },
  { key: 'company', label: 'Company', placeholder: COMPANY_LEGAL_NAME },
  { key: 'phone', label: 'Phone', placeholder: COMPANY_PHONE, keyboard: 'phone-pad' },
  { key: 'cell', label: 'Cell (optional)', placeholder: 'Leave blank to skip', keyboard: 'phone-pad' },
  { key: 'email', label: 'Email', placeholder: COMPANY_EMAIL, keyboard: 'email-address' },
  { key: 'website', label: 'Website', placeholder: COMPANY_WEBSITE, keyboard: 'url' },
  { key: 'location', label: 'Location', placeholder: COMPANY_LOCATION },
];

function defaultTitle(role: RoleInfo | null): string {
  switch (role?.realRole ?? role?.role) {
    case 'owner':
      return 'Owner';
    case 'operator':
      return 'Operations';
    case 'sales_manager':
      return 'Sales Manager';
    case 'sales':
      return 'Solar Specialist';
    default:
      return 'Solar Technician';
  }
}

/** The card built from what the app knows, before any edits. */
export function defaultCard(role: RoleInfo | null, myLine: string | null): BusinessCard {
  const email = role?.email?.toLowerCase() ?? '';
  return {
    name: role?.displayName?.trim() || '',
    title: defaultTitle(role),
    company: COMPANY_LEGAL_NAME,
    phone: myLine ? formatPhone(myLine) : COMPANY_PHONE,
    cell: '',
    // A personal Gmail login is not what goes on a business card.
    email: email.endsWith('@dcsolarkc.com') ? email : COMPANY_EMAIL,
    website: COMPANY_WEBSITE,
    location: COMPANY_LOCATION,
  };
}

const storageKey = (email: string) => `dc.businessCard.v1:${email.toLowerCase()}`;

/** Saved edits for this login on this device, or null. */
export async function loadSavedCard(email: string | null | undefined): Promise<Partial<BusinessCard> | null> {
  if (!email) return null;
  try {
    const raw = await AsyncStorage.getItem(storageKey(email));
    return raw ? (JSON.parse(raw) as Partial<BusinessCard>) : null;
  } catch {
    return null;
  }
}

export async function saveCard(email: string | null | undefined, card: BusinessCard): Promise<boolean> {
  if (!email) return false;
  try {
    await AsyncStorage.setItem(storageKey(email), JSON.stringify(card));
    return true;
  } catch {
    return false;
  }
}

export async function clearSavedCard(email: string | null | undefined): Promise<void> {
  if (!email) return;
  try {
    await AsyncStorage.removeItem(storageKey(email));
  } catch {
    // Nothing saved is the same as cleared.
  }
}

// ---------------------------------------------------------------- vCard 3.0

/** RFC 2426 text escaping: backslash, comma, semicolon, newline. */
function esc(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

/** "(816) 274-2415" → "+18162742415"; anything else passes through trimmed. */
function telValue(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return phone.trim();
}

function websiteUrl(site: string): string {
  const s = site.trim();
  if (!s) return '';
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

/** Folds a long line at 75 characters, as the vCard spec asks (continuations start with a space). */
function fold(line: string): string {
  if (line.length <= 75) return line;
  const parts = [line.slice(0, 75)];
  for (let i = 75; i < line.length; i += 74) parts.push(` ${line.slice(i, i + 74)}`);
  return parts.join('\r\n');
}

/** "Kansas City, MO 64086" → city, region, postal code (best effort). */
function splitLocation(location: string): { city: string; region: string; postal: string } {
  const m = location.trim().match(/^(.*?),\s*([A-Za-z]{2})\s*(\d{5})?$/);
  if (m) return { city: m[1].trim(), region: m[2].toUpperCase(), postal: m[3] ?? '' };
  return { city: location.trim(), region: '', postal: '' };
}

/**
 * The card as vCard 3.0 text — the format iPhone and Android both import.
 * `withPhoto` adds the logo (for the shared file; too big for the QR).
 */
export function buildVCard(card: BusinessCard, { withPhoto = false }: { withPhoto?: boolean } = {}): string {
  const words = card.name.trim().split(/\s+/).filter(Boolean);
  const first = words.length > 1 ? words.slice(0, -1).join(' ') : (words[0] ?? '');
  const last = words.length > 1 ? words[words.length - 1] : '';
  const where = splitLocation(card.location);

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${esc(last)};${esc(first)};;;`,
    `FN:${esc(card.name.trim() || card.company.trim())}`,
    card.company.trim() ? `ORG:${esc(card.company.trim())}` : '',
    card.title.trim() ? `TITLE:${esc(card.title.trim())}` : '',
    card.phone.trim() ? `TEL;TYPE=WORK,VOICE:${telValue(card.phone)}` : '',
    card.cell.trim() ? `TEL;TYPE=CELL:${telValue(card.cell)}` : '',
    card.email.trim() ? `EMAIL;TYPE=INTERNET,WORK:${card.email.trim()}` : '',
    card.website.trim() ? `URL:${websiteUrl(card.website)}` : '',
    card.location.trim() ? `ADR;TYPE=WORK:;;;${esc(where.city)};${esc(where.region)};${esc(where.postal)};USA` : '',
    withPhoto ? fold(`PHOTO;ENCODING=b;TYPE=JPEG:${CONTACT_PHOTO_JPEG_BASE64}`) : '',
    'END:VCARD',
  ];
  return `${lines.filter(Boolean).join('\r\n')}\r\n`;
}

/** The same details as a short text message. */
export function cardAsText(card: BusinessCard): string {
  const head = [card.name.trim(), [card.title.trim(), card.company.trim()].filter(Boolean).join(' · ')].filter(Boolean);
  const body = [
    card.phone.trim() ? `📞 ${card.phone.trim()}` : '',
    card.cell.trim() ? `📱 ${card.cell.trim()}` : '',
    card.email.trim() ? `✉️ ${card.email.trim()}` : '',
    card.website.trim() ? `🌐 ${websiteUrl(card.website)}` : '',
  ].filter(Boolean);
  return [...head, '', ...body].join('\n').trim();
}

function fileName(card: BusinessCard): string {
  const base = `${card.name.trim() || 'DC Solar'} DC Solar`.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || 'DC-Solar'}.vcf`;
}

export type ShareResult = { ok: true; how: 'shared' | 'downloaded' | 'copied' } | { ok: false; message: string };

/**
 * Sends the card as a .vcf contact file: the share sheet on the phone (AirDrop,
 * Messages, Mail — the other person taps it and gets "Create New Contact"),
 * the browser's share sheet or a download on the web.
 */
export async function shareCardFile(card: BusinessCard): Promise<ShareResult> {
  const vcard = buildVCard(card, { withPhoto: true });
  const name = fileName(card);
  try {
    if (Platform.OS === 'web') {
      const blob = new Blob([vcard], { type: 'text/vcard' });
      const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { canShare?: (d: unknown) => boolean }) : null;
      if (nav?.share && nav.canShare) {
        const file = new (globalThis as unknown as { File: typeof globalThis.File }).File([blob], name, { type: 'text/vcard' });
        if (nav.canShare({ files: [file] })) {
          try {
            await nav.share({ files: [file], title: card.name || 'DC Solar' } as ShareData);
            return { ok: true, how: 'shared' };
          } catch (e) {
            if ((e as { name?: string })?.name === 'AbortError') return { ok: true, how: 'shared' };
          }
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return { ok: true, how: 'downloaded' };
    }
    if (!(await Sharing.isAvailableAsync())) return { ok: false, message: 'Sharing is not available on this device.' };
    const file = new File(Paths.cache, name);
    if (file.exists) file.delete();
    file.create();
    file.write(vcard);
    await Sharing.shareAsync(file.uri, { mimeType: 'text/vcard', UTI: 'public.vcard', dialogTitle: card.name || 'DC Solar' });
    return { ok: true, how: 'shared' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not share the card.' };
  }
}

/** Sends the card as plain text (share sheet), or copies it when there is no share sheet. */
export async function shareCardText(card: BusinessCard): Promise<ShareResult> {
  return shareMessage(cardAsText(card), 'Could not share the card.');
}

/**
 * Sends the signed-in person's service-plan brochure link (2026-12-18, Devon:
 * "I want to be able to send the brochure") through the same share sheet, with
 * the same copy-to-clipboard fallback on the web.
 */
export async function shareBrochureLink(card: BusinessCard, url: string): Promise<ShareResult> {
  const from = card.name.trim() ? ` from ${card.name.trim()}` : '';
  const message = `Here's the DC Solar KC service-plan brochure${from}: ${url}`;
  return shareMessage(message, 'Could not share the brochure.');
}

async function shareMessage(message: string, failure: string): Promise<ShareResult> {
  try {
    if (Platform.OS === 'web' && (typeof navigator === 'undefined' || !navigator.share)) {
      await Clipboard.setStringAsync(message);
      return { ok: true, how: 'copied' };
    }
    await Share.share({ message });
    return { ok: true, how: 'shared' };
  } catch {
    try {
      await Clipboard.setStringAsync(message);
      return { ok: true, how: 'copied' };
    } catch {
      return { ok: false, message: failure };
    }
  }
}
