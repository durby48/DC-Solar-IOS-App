/**
 * job-photos-export — the two "get the job's pictures out" buttons on a job's
 * Photos section (Devon, 2026-12-07: "add a 'download as PDF' button for the
 * job pictures, or a hyperlink to the dropbox folder / quick copy of the
 * dropbox share link").
 *
 *   POST { action: 'dropbox_link', job_id }
 *     → { ok, kind: 'shared' | 'folder', url, path, note? }
 *     The job's Dropbox folder comes from `dropbox_job_folders` (filled by
 *     dropbox-sync: one folder per job, follows renames). With the Dropbox
 *     app's `sharing.read` + `sharing.write` scopes we return a real shared
 *     link (an existing one is reused; a new one is created and CACHED on the
 *     row). Without them Dropbox answers `missing_scope` and we fall back to
 *     `kind: 'folder'` — https://www.dropbox.com/home/<path>, which opens the
 *     folder only for someone signed in to the DC Solar Dropbox account.
 *
 *   POST { action: 'pdf', job_id, part? }
 *     → { ok, url, downloadUrl, fileName, part, parts, photoCount, from, to, cached }
 *     Builds a PDF with pdf-lib (no third-party renderer, so no customer data
 *     leaves Supabase): a cover block (DC Solar, job number, customer, address,
 *     date) then two photos per Letter page with date / uploader / caption.
 *     Photos are fetched through Storage image transforms (≤1200 px JPEG,
 *     ~100 KB each) so a part stays small, and embedding a JPEG is a byte copy
 *     — no decoding, which keeps us far inside the 2 s CPU budget. A job with
 *     more than PART_SIZE photos is split into parts; the caller asks for each.
 *     The file is stored at job-photos/exports/<job_id>/<fingerprint>-pN.pdf;
 *     the fingerprint is a hash of that part's photo ids, so asking again with
 *     no new photos just re-signs the existing file. Signed URL valid 1 hour.
 *
 * AUTH: verify_jwt ON. Visibility is whatever RLS already says: the job and
 * its photos are read with the CALLER's JWT (job_photos: any company member —
 * admins and crew; sales logins see none), so this function can never show a
 * photo the app would not. The service role is used only afterwards, for the
 * storage bytes, the Dropbox token and the cache columns.
 *
 * Never logged: tokens, photo bytes.
 */

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'npm:pdf-lib@1.17.1';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const COMPANY = 'dc-solar';
const BUCKET = 'job-photos';
/** Photos per PDF part. ~100 KB each after the transform → ~4 MB files. */
const PART_SIZE = 40;
const FETCH_CONCURRENCY = 6;
const IMAGE_MAX = 1100;
const IMAGE_QUALITY = 60;
/** Bump when the layout or image settings change, so cached PDFs are rebuilt. */
const RENDER_VERSION = 2;
const SIGNED_URL_SECONDS = 60 * 60;
const LOCAL_TZ = 'America/Chicago';
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ok(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify({ ok: true, ...payload }), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}

function fail(status: number, code: string, error: string): Response {
  return new Response(JSON.stringify({ ok: false, code, error }), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });
}

interface JobRow {
  id: string;
  job_number: string | null;
  name: string | null;
  address: string | null;
  customer_id: string | null;
}

interface PhotoRow {
  id: string;
  storage_path: string;
  caption: string | null;
  uploaded_by: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Dropbox
// ---------------------------------------------------------------------------

interface DropboxCreds {
  client_id: string;
  client_secret: string;
  access_token: string | null;
  refresh_token: string;
  expires_at: string | null;
}

/** Same refresh-and-store as dropbox-sync (the credentials live in a table). */
async function dropboxToken(admin: SupabaseClient): Promise<string> {
  const { data } = await admin
    .from('integration_secrets')
    .select('client_id, client_secret, access_token, refresh_token, expires_at')
    .eq('company', COMPANY)
    .eq('provider', 'dropbox')
    .maybeSingle();
  const creds = data as DropboxCreds | null;
  if (!creds?.client_id || !creds?.client_secret || !creds?.refresh_token) {
    throw new Error('Dropbox is not connected (see docs/DROPBOX_SETUP.md).');
  }
  const expiresAt = creds.expires_at ? Date.parse(creds.expires_at) : NaN;
  if (creds.access_token && Number.isFinite(expiresAt) && expiresAt - Date.now() > REFRESH_MARGIN_MS) {
    return creds.access_token;
  }
  const res = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${creds.client_id}:${creds.client_secret}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: creds.refresh_token }).toString(),
  });
  if (!res.ok) throw new Error(`Dropbox refused the refresh token (${res.status}).`);
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('Dropbox returned no access token.');
  await admin
    .from('integration_secrets')
    .update({
      access_token: json.access_token,
      expires_at: new Date(Date.now() + (json.expires_in ?? 14400) * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('company', COMPANY)
    .eq('provider', 'dropbox');
  return json.access_token;
}

async function dropboxPost(
  token: string,
  endpoint: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> | null; text: string }> {
  const res = await fetch(`https://api.dropboxapi.com/2/${endpoint}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text };
}

/** https://www.dropbox.com/home/DC%20Solar/Jobs/… — opens for the signed-in account owner. */
function folderDeepLink(path: string): string {
  return 'https://www.dropbox.com/home' + path.split('/').map(encodeURIComponent).join('/');
}

const SCOPE_NOTE =
  'This link opens the folder only for someone signed in to the DC Solar Dropbox. ' +
  'For a link anyone can open, add the sharing.read + sharing.write scopes to the ' +
  'Dropbox app and reconnect (docs/DROPBOX_SETUP.md).';

async function dropboxLink(admin: SupabaseClient, jobId: string): Promise<Response> {
  const { data: row } = await admin
    .from('dropbox_job_folders')
    .select('path_display, path_lower, status, shared_url, shared_url_path')
    .eq('job_id', jobId)
    .maybeSingle();
  const folder = row as {
    path_display: string | null;
    path_lower: string | null;
    status: string | null;
    shared_url: string | null;
    shared_url_path: string | null;
  } | null;
  const path = folder?.path_display ?? folder?.path_lower ?? null;
  if (!folder || !path || folder.status !== 'ready') {
    return fail(
      409,
      'no_folder',
      'This job has no Dropbox folder yet. It is created automatically within ~15 minutes of the job being made.',
    );
  }

  // Cached and the folder has not moved since → no Dropbox call at all.
  if (folder.shared_url && folder.shared_url_path === folder.path_lower) {
    return ok({ kind: 'shared', url: folder.shared_url, path, cached: true });
  }

  let token: string;
  try {
    token = await dropboxToken(admin);
  } catch (e) {
    return ok({
      kind: 'folder',
      url: folderDeepLink(path),
      path,
      note: `${e instanceof Error ? e.message : 'Dropbox is unavailable.'} ${SCOPE_NOTE}`,
    });
  }

  const missingScope = (r: { json: Record<string, unknown> | null; text: string }) =>
    r.text.includes('missing_scope');

  // 1) Reuse an existing link on exactly this folder.
  const listed = await dropboxPost(token, 'sharing/list_shared_links', { path, direct_only: true });
  let url: string | null = null;
  if (listed.ok) {
    const links = (listed.json?.links as Array<{ url?: string }> | undefined) ?? [];
    url = links.find((l) => typeof l.url === 'string')?.url ?? null;
  } else if (missingScope(listed)) {
    return ok({ kind: 'folder', url: folderDeepLink(path), path, scope_missing: true, note: SCOPE_NOTE });
  }

  // 2) None yet → create one (default settings: anyone with the link, view only).
  if (!url) {
    const made = await dropboxPost(token, 'sharing/create_shared_link_with_settings', { path });
    if (made.ok) {
      url = typeof made.json?.url === 'string' ? (made.json.url as string) : null;
    } else if (missingScope(made)) {
      return ok({ kind: 'folder', url: folderDeepLink(path), path, scope_missing: true, note: SCOPE_NOTE });
    } else if (made.text.includes('shared_link_already_exists')) {
      const err = made.json?.error as { shared_link_already_exists?: { metadata?: { url?: string } } } | undefined;
      url = err?.shared_link_already_exists?.metadata?.url ?? null;
    } else {
      return ok({
        kind: 'folder',
        url: folderDeepLink(path),
        path,
        note: `Dropbox would not make a share link (${made.status}). ${SCOPE_NOTE}`,
      });
    }
  }
  if (!url) {
    return ok({ kind: 'folder', url: folderDeepLink(path), path, note: SCOPE_NOTE });
  }

  await admin
    .from('dropbox_job_folders')
    .update({ shared_url: url, shared_url_path: folder.path_lower, shared_url_at: new Date().toISOString() })
    .eq('job_id', jobId);
  return ok({ kind: 'shared', url, path, cached: false });
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

/** Helvetica is WinAnsi-only; anything else would throw inside pdf-lib. */
function pdfSafe(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, '')
    .trim();
}

function fmtDate(iso: string, withTime: boolean): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: LOCAL_TZ,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  })
    .format(d)
    .replace(/[\u00A0\u2000-\u200B\u202F]/g, ' ');
}

/** Cut `text` to fit `maxWidth`, adding an ellipsis when it was cut. */
function fit(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let s = text;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}...`, size) > maxWidth) s = s.slice(0, -1);
  return `${s}...`;
}

/** Word-wrap into at most `maxLines` lines. */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      line = next;
    } else {
      if (line) lines.push(line);
      line = w;
      if (lines.length === maxLines) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
    lines[maxLines - 1] = fit(`${lines[maxLines - 1]}...`, font, size, maxWidth);
  }
  return lines;
}

async function sha1Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Downscaled JPEG via Storage image transforms; falls back to the original object. */
async function fetchPhoto(admin: SupabaseClient, path: string): Promise<Uint8Array | null> {
  const attempts = [
    () =>
      admin.storage.from(BUCKET).download(path, {
        transform: { width: IMAGE_MAX, height: IMAGE_MAX, quality: IMAGE_QUALITY, resize: 'contain', format: 'origin' },
      }),
    () => admin.storage.from(BUCKET).download(path),
  ];
  for (const attempt of attempts) {
    try {
      const { data, error } = await attempt();
      if (error || !data) continue;
      const bytes = new Uint8Array(await data.arrayBuffer());
      if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) return bytes; // JPEG
      if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return bytes; // PNG
    } catch {
      // try the next source
    }
  }
  return null;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

const PAGE_W = 612; // Letter, points
const PAGE_H = 792;
const MARGIN = 36;
const INK = rgb(0.12, 0.11, 0.1);
const SOFT = rgb(0.42, 0.4, 0.38);
const ACCENT = rgb(0.85, 0.6, 0.2);

interface BuildInput {
  job: JobRow;
  customerName: string | null;
  photos: PhotoRow[];
  images: Array<Uint8Array | null>;
  names: Record<string, string>;
  part: number;
  parts: number;
  from: number;
  total: number;
}

async function buildPdf(input: BuildInput): Promise<Uint8Array> {
  const { job, customerName, photos, images, names, part, parts, from, total } = input;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const jobNo = pdfSafe(job.job_number ?? 'Job');
  doc.setTitle(`${jobNo} photos${parts > 1 ? ` (part ${part} of ${parts})` : ''}`);
  doc.setAuthor('DC Solar LLC');
  doc.setCreator('DC Solar app');

  const contentW = PAGE_W - 2 * MARGIN;
  let pageNo = 0;
  const newPage = (): PDFPage => {
    const p = doc.addPage([PAGE_W, PAGE_H]);
    pageNo += 1;
    p.drawText(fit(`DC Solar LLC  |  ${jobNo}${customerName ? `  |  ${pdfSafe(customerName)}` : ''}`, font, 8, contentW - 60), {
      x: MARGIN,
      y: 20,
      size: 8,
      font,
      color: SOFT,
    });
    const label = `Page ${pageNo}`;
    p.drawText(label, { x: PAGE_W - MARGIN - font.widthOfTextAtSize(label, 8), y: 20, size: 8, font, color: SOFT });
    return p;
  };

  // ---- cover block (top of page 1) ----
  let page = newPage();
  let y = PAGE_H - MARGIN;
  page.drawRectangle({ x: MARGIN, y: y - 4, width: contentW, height: 4, color: ACCENT });
  y -= 30;
  page.drawText('DC Solar LLC', { x: MARGIN, y, size: 22, font: bold, color: INK });
  const title = parts > 1 ? `Job photos - part ${part} of ${parts}` : 'Job photos';
  page.drawText(title, { x: PAGE_W - MARGIN - font.widthOfTextAtSize(title, 12), y: y + 4, size: 12, font, color: SOFT });
  y -= 26;
  const lines: Array<[string, string]> = [
    ['Job', [jobNo, job.name ? pdfSafe(job.name) : ''].filter(Boolean).join(' - ')],
    ['Customer', customerName ? pdfSafe(customerName) : '-'],
    ['Address', job.address ? pdfSafe(job.address) : '-'],
    [
      'Photos',
      parts > 1 ? `${from}-${from + photos.length - 1} of ${total}` : `${total}`,
    ],
    ['Generated', fmtDate(new Date().toISOString(), true)],
  ];
  for (const [k, v] of lines) {
    page.drawText(k, { x: MARGIN, y, size: 10, font: bold, color: SOFT });
    page.drawText(fit(v, font, 11, contentW - 80), { x: MARGIN + 80, y, size: 11, font, color: INK });
    y -= 16;
  }
  y -= 6;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_W - MARGIN, y }, thickness: 0.5, color: SOFT });
  y -= 12;

  // ---- photos: two per page; the first page fits what is left under the cover ----
  const FOOTER = 36;
  const CAPTION_H = 40;
  const SLOT_FULL = (PAGE_H - MARGIN - FOOTER - 12) / 2; // two slots per normal page
  for (let i = 0; i < photos.length; i++) {
    const slotH = SLOT_FULL;
    if (y - slotH < FOOTER) {
      page = newPage();
      y = PAGE_H - MARGIN;
    }
    const photo = photos[i];
    const bytes = images[i];
    const boxH = slotH - CAPTION_H - 8;
    const top = y;
    if (bytes) {
      try {
        const img = bytes[0] === 0xff ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
        const scale = Math.min(contentW / img.width, boxH / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        page.drawImage(img, { x: MARGIN + (contentW - w) / 2, y: top - h, width: w, height: h });
        y = top - h;
      } catch {
        page.drawText('(photo could not be read)', { x: MARGIN, y: top - 20, size: 10, font, color: SOFT });
        y = top - 30;
      }
    } else {
      page.drawText('(photo unavailable)', { x: MARGIN, y: top - 20, size: 10, font, color: SOFT });
      y = top - 30;
    }
    // caption block
    y -= 13;
    const who = photo.uploaded_by ? names[photo.uploaded_by.toLowerCase()] ?? photo.uploaded_by : null;
    const meta = `#${from + i}  |  ${fmtDate(photo.created_at, true)}${who ? `  |  ${pdfSafe(who)}` : ''}`;
    page.drawText(fit(meta, bold, 9, contentW), { x: MARGIN, y, size: 9, font: bold, color: SOFT });
    if (photo.caption && pdfSafe(photo.caption)) {
      for (const ln of wrap(pdfSafe(photo.caption), font, 10, contentW, 2)) {
        y -= 12;
        page.drawText(ln, { x: MARGIN, y, size: 10, font, color: INK });
      }
    }
    y = Math.min(y - 14, top - slotH);
  }

  return await doc.save();
}

async function photosPdf(
  admin: SupabaseClient,
  job: JobRow,
  allPhotos: PhotoRow[],
  requestedPart: number,
): Promise<Response> {
  if (allPhotos.length === 0) return fail(404, 'no_photos', 'This job has no photos yet.');
  const parts = Math.ceil(allPhotos.length / PART_SIZE);
  const part = Math.min(Math.max(1, Math.floor(requestedPart) || 1), parts);
  const start = (part - 1) * PART_SIZE;
  const photos = allPhotos.slice(start, start + PART_SIZE);
  const from = start + 1;

  const jobNo = (job.job_number ?? 'Job').replace(/[^A-Za-z0-9-]+/g, '-');
  const fileName = parts > 1 ? `${jobNo}-Photos-${part}-of-${parts}.pdf` : `${jobNo}-Photos.pdf`;
  // Fingerprint covers what is ON these pages (ids + captions) and the split.
  const fp = (
    await sha1Hex(
      JSON.stringify([RENDER_VERSION, parts, part, photos.map((p) => [p.id, p.caption ?? ''])]),
    )
  ).slice(0, 16);
  const dir = `exports/${job.id}`;
  const objectPath = `${dir}/${fp}-${fileName}`;

  /** `url` displays inline (in-app browser); `downloadUrl` saves as `fileName`. */
  const sign = async (): Promise<{ url: string; downloadUrl: string }> => {
    const bucket = admin.storage.from(BUCKET);
    const [view, dl] = await Promise.all([
      bucket.createSignedUrl(objectPath, SIGNED_URL_SECONDS),
      bucket.createSignedUrl(objectPath, SIGNED_URL_SECONDS, { download: fileName }),
    ]);
    if (view.error || !view.data?.signedUrl || dl.error || !dl.data?.signedUrl) {
      throw new Error(view.error?.message ?? dl.error?.message ?? 'Could not sign the PDF link.');
    }
    return { url: view.data.signedUrl, downloadUrl: dl.data.signedUrl };
  };

  // Cached?
  const { data: existing } = await admin.storage.from(BUCKET).list(dir, { search: fp, limit: 5 });
  if ((existing ?? []).some((o) => `${dir}/${o.name}` === objectPath)) {
    return ok({ ...(await sign()), fileName, part, parts, photoCount: allPhotos.length, from, to: start + photos.length, cached: true });
  }

  // Uploader display names.
  const emails = [...new Set(photos.map((p) => p.uploaded_by?.toLowerCase()).filter((e): e is string => !!e))];
  const names: Record<string, string> = {};
  if (emails.length) {
    const { data: emps } = await admin
      .from('employees')
      .select('email, display_name')
      .eq('company', COMPANY)
      .in('email', emails);
    for (const e of (emps as Array<{ email: string; display_name: string | null }> | null) ?? []) {
      if (e.display_name) names[e.email.toLowerCase()] = e.display_name;
    }
  }

  let customerName: string | null = null;
  if (job.customer_id) {
    const { data: c } = await admin.from('customers').select('name').eq('id', job.customer_id).maybeSingle();
    customerName = (c as { name?: string } | null)?.name ?? null;
  }

  const images = await mapLimit(photos, FETCH_CONCURRENCY, (p) => fetchPhoto(admin, p.storage_path));
  const pdf = await buildPdf({ job, customerName, photos, images, names, part, parts, from, total: allPhotos.length });

  const { error: upErr } = await admin.storage
    .from(BUCKET)
    .upload(objectPath, pdf, { contentType: 'application/pdf', upsert: true });
  if (upErr) return fail(500, 'storage_error', `Could not save the PDF: ${upErr.message}`);

  // Drop older builds of this same part (stale fingerprints) so exports/ does not grow forever.
  const { data: siblings } = await admin.storage.from(BUCKET).list(dir, { limit: 200 });
  const stale = (siblings ?? [])
    .map((o) => `${dir}/${o.name}`)
    .filter((p) => p !== objectPath && p.endsWith(`-${fileName}`));
  if (stale.length) await admin.storage.from(BUCKET).remove(stale);

  return ok({
    ...(await sign()),
    fileName,
    part,
    parts,
    photoCount: allPhotos.length,
    from,
    to: start + photos.length,
    cached: false,
    missing: images.filter((b) => !b).length,
    bytes: pdf.length,
  });
}

// ---------------------------------------------------------------------------

/** The `role` claim of a JWT (signature already verified by the gateway). */
function jwtRole(jwt: string): string | null {
  try {
    const part = jwt.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const role = (JSON.parse(json) as { role?: unknown }).role;
    return typeof role === 'string' ? role : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'POST only');

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    if (!supabaseUrl || !serviceKey || !anonKey) {
      return fail(500, 'server_error', 'The function is missing its Supabase environment.');
    }
    const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!jwt) return fail(401, 'unauthorized', 'Sign in first.');
    // Reads that decide WHAT the caller may see go through their own JWT (RLS).
    // A server-side caller holding the service role key reads as the service role
    // (verify_jwt is ON, so the gateway has already checked the signature).
    const asCaller =
      jwt === serviceKey || jwtRole(jwt) === 'service_role'
        ? admin
        : createClient(supabaseUrl, anonKey, {
            auth: { persistSession: false },
            global: { headers: { Authorization: `Bearer ${jwt}` } },
          });

    let payload: { action?: string; job_id?: string; part?: number } = {};
    try {
      payload = (await req.json()) as typeof payload;
    } catch {
      return fail(400, 'bad_request', 'Invalid JSON body.');
    }
    const jobId = String(payload.job_id ?? '');
    if (!UUID_RE.test(jobId)) return fail(400, 'bad_request', 'job_id (uuid) is required.');
    if (payload.action !== 'dropbox_link' && payload.action !== 'pdf') {
      return fail(400, 'bad_request', "action must be 'dropbox_link' or 'pdf'.");
    }

    const { data: jobData, error: jobErr } = await asCaller
      .from('jobs')
      .select('id, job_number, name, address, customer_id')
      .eq('id', jobId)
      .maybeSingle();
    if (jobErr) return fail(401, 'unauthorized', 'Could not read the job with your sign-in.');
    if (!jobData) return fail(404, 'not_found', 'Job not found (or not visible to you).');
    const job = jobData as JobRow;

    // Same gate as the photos themselves (job_photos RLS = is_company_member).
    if (asCaller !== admin) {
      const { data: member } = await asCaller.rpc('is_company_member', { comp: COMPANY });
      if (member !== true) return fail(403, 'forbidden', "Your account can't see job photos.");
    }

    if (payload.action === 'dropbox_link') return await dropboxLink(admin, jobId);

    const { data: photoData, error: photoErr } = await asCaller
      .from('job_photos')
      .select('id, storage_path, caption, uploaded_by, created_at')
      .eq('job_id', jobId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true });
    if (photoErr) return fail(500, 'server_error', 'Could not read the photos.');
    return await photosPdf(admin, job, (photoData as PhotoRow[]) ?? [], Number(payload.part ?? 1));
  } catch (e) {
    return fail(500, 'server_error', e instanceof Error ? e.message : 'Export failed.');
  }
});
