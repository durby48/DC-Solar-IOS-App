/**
 * "Create PDF" for a solar proposal (2026-12-14).
 *
 * Web: the proposal opens in a new tab and the browser's print dialog comes
 * up — "Save as PDF" there. (The estimate path's `render-document` function
 * stores a PDF against a finance_entries row and a job; a proposal has
 * neither, so it is not reused.)
 * Phone: expo-print renders the same HTML to a PDF and the share sheet opens
 * it (Mail, Messages, Files) under its proposal number.
 */
import { Platform } from 'react-native';

import { shareLocalPdf } from '@/lib/pdf';

export async function createProposalPdf(html: string, fileName: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (Platform.OS === 'web') {
    try {
      const w = window.open('', '_blank');
      if (!w) return { ok: false, message: 'The browser blocked the new tab. Allow pop-ups for this site and try again.' };
      w.document.open();
      w.document.write(html);
      w.document.close();
      w.document.title = fileName.replace(/\.pdf$/i, '');
      const images = Array.from(w.document.images);
      await Promise.race([
        Promise.all(
          images.map((img) =>
            img.complete ? Promise.resolve() : new Promise<void>((r) => {
              img.onload = () => r();
              img.onerror = () => r();
            }),
          ),
        ),
        new Promise((r) => setTimeout(r, 8000)),
      ]);
      w.focus();
      w.print();
      return { ok: true };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Could not open the print view.' };
    }
  }
  try {
    const Print = await import('expo-print');
    const { uri } = await Print.printToFileAsync({ html });
    const shared = await shareLocalPdf(uri, fileName);
    return shared ? { ok: true } : { ok: false, message: 'The PDF was made but sharing is not available here.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Could not create the PDF.' };
  }
}
