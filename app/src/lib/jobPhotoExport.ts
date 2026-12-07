/**
 * Getting a job's photos OUT of the app: the Dropbox folder link and the
 * "Download as PDF" export. Both are one call to the `job-photos-export` edge
 * function (server-side, so this ships over the air — no native change).
 *
 * Visibility is the photos' own: the function reads the job and its photos
 * with the caller's sign-in (RLS), so anyone who can see a job's photos
 * (admins and crew) can export them, and sales logins cannot.
 */

import { readFunctionError } from '@/lib/artwork';
import { supabase } from '@/lib/supabase';

/** Photos per PDF part — keep in step with PART_SIZE in the edge function. */
export const PHOTO_PDF_PART_SIZE = 40;

export type DropboxLink =
  | {
      ok: true;
      /** 'shared' = a real Dropbox share link anyone can open.
       *  'folder' = dropbox.com/home/… — opens only for someone signed in to
       *  the DC Solar Dropbox (the app lacks the sharing scopes). */
      kind: 'shared' | 'folder';
      url: string;
      path: string;
      note?: string;
    }
  | { ok: false; message: string };

export type PhotoPdf =
  | {
      ok: true;
      /** Displays inline (in-app browser). */
      url: string;
      /** Same file, served as a download named `fileName`. */
      downloadUrl: string;
      fileName: string;
      part: number;
      parts: number;
      photoCount: number;
      from: number;
      to: number;
    }
  | { ok: false; message: string };

async function call(body: Record<string, unknown>): Promise<Record<string, unknown> | string> {
  try {
    const { data, error } = await supabase.functions.invoke('job-photos-export', { body });
    if (error) return (await readFunctionError(error)) ?? error.message ?? 'The export failed.';
    const result = data as Record<string, unknown> | null;
    if (!result || result.ok !== true) {
      return typeof result?.error === 'string' ? result.error : 'The export failed.';
    }
    return result;
  } catch (e) {
    return e instanceof Error ? e.message : 'Could not reach the server.';
  }
}

export async function fetchJobDropboxLink(jobId: string): Promise<DropboxLink> {
  const r = await call({ action: 'dropbox_link', job_id: jobId });
  if (typeof r === 'string') return { ok: false, message: r };
  return {
    ok: true,
    kind: r.kind === 'shared' ? 'shared' : 'folder',
    url: String(r.url ?? ''),
    path: String(r.path ?? ''),
    note: typeof r.note === 'string' ? r.note : undefined,
  };
}

/** Build (or re-use) the PDF of one part of a job's photos. `part` is 1-based. */
export async function fetchJobPhotosPdf(jobId: string, part = 1): Promise<PhotoPdf> {
  const r = await call({ action: 'pdf', job_id: jobId, part });
  if (typeof r === 'string') return { ok: false, message: r };
  return {
    ok: true,
    url: String(r.url ?? ''),
    downloadUrl: String(r.downloadUrl ?? r.url ?? ''),
    fileName: String(r.fileName ?? 'Job-Photos.pdf'),
    part: Number(r.part ?? part),
    parts: Number(r.parts ?? 1),
    photoCount: Number(r.photoCount ?? 0),
    from: Number(r.from ?? 1),
    to: Number(r.to ?? 0),
  };
}
