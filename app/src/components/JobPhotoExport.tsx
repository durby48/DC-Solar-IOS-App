import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';

import { colors, radii, spacing } from '@/constants/theme';
import {
  fetchJobDropboxLink,
  fetchJobPhotosPdf,
  PHOTO_PDF_PART_SIZE,
  type DropboxLink,
  type PhotoPdf,
} from '@/lib/jobPhotoExport';
import { shareDocument, viewDocument } from '@/lib/pdf';

type Busy = null | 'dropbox' | 'pdf';
type DropboxOk = Extract<DropboxLink, { ok: true }>;
type PdfOk = Extract<PhotoPdf, { ok: true }>;

/**
 * The two export buttons under a job's "Photos" title (2026-12-07):
 *
 *  • **Dropbox folder** — copies the job folder's Dropbox link to the
 *    clipboard and shows Open / Share. A real share link when the Dropbox app
 *    has the sharing scopes; otherwise a dropbox.com/home link that only opens
 *    for someone signed in to the DC Solar Dropbox (the panel says so).
 *  • **PDF** — the job's photos as a PDF (cover + two photos a page), built by
 *    the `job-photos-export` edge function. Jobs with more than 40 photos are
 *    split into parts; you pick one. Native opens it in the in-app browser and
 *    offers the share sheet (Files, Mail, AirDrop…); web offers a download.
 *
 * Everything is server-side or already in the binary (expo-clipboard since
 * build 29), so this ships over the air.
 */
export function JobPhotoExport({ jobId, photoCount }: { jobId: string; photoCount: number }) {
  const [busy, setBusy] = useState<Busy>(null);
  const [busyPart, setBusyPart] = useState<number | null>(null);
  const [dropbox, setDropbox] = useState<DropboxOk | null>(null);
  const [copied, setCopied] = useState(false);
  const [pdf, setPdf] = useState<PdfOk | null>(null);
  const [choosingPart, setChoosingPart] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parts = Math.max(1, Math.ceil(photoCount / PHOTO_PDF_PART_SIZE));

  const copy = async (url: string) => {
    try {
      await Clipboard.setStringAsync(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const pressDropbox = async () => {
    if (busy) return;
    setError(null);
    setPdf(null);
    setChoosingPart(false);
    if (dropbox) {
      // Second tap closes the panel.
      setDropbox(null);
      return;
    }
    setBusy('dropbox');
    const r = await fetchJobDropboxLink(jobId);
    setBusy(null);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setDropbox(r);
    setCopied(false);
    await copy(r.url);
  };

  const makePdf = async (part: number) => {
    setError(null);
    setBusy('pdf');
    setBusyPart(part);
    const r = await fetchJobPhotosPdf(jobId, part);
    setBusy(null);
    setBusyPart(null);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setPdf(r);
    // Native: open right away in the in-app browser. Web: a new tab opened
    // after an await is popup-blocked, so the panel's button does it.
    if (Platform.OS !== 'web') void viewDocument(r.url);
  };

  const pressPdf = () => {
    if (busy) return;
    setDropbox(null);
    setPdf(null);
    if (parts > 1) {
      setChoosingPart((v) => !v);
      return;
    }
    void makePdf(1);
  };

  const sharePdf = async (p: PdfOk) => {
    const shared = await shareDocument(p.downloadUrl, p.fileName);
    if (!shared) setError('Could not open the share sheet. Try Open instead.');
  };

  const shareLink = async (url: string) => {
    try {
      await Share.share(Platform.OS === 'ios' ? { url } : { message: url });
    } catch {
      // dismissed
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <ActionChip
          icon="logo-dropbox"
          label="Dropbox folder"
          active={dropbox != null}
          loading={busy === 'dropbox'}
          onPress={() => void pressDropbox()}
        />
        {photoCount > 0 ? (
          <ActionChip
            icon="document-text-outline"
            label={parts > 1 ? 'PDF…' : 'Download PDF'}
            active={choosingPart || pdf != null}
            loading={busy === 'pdf' && parts === 1}
            onPress={pressPdf}
          />
        ) : null}
      </View>

      {choosingPart ? (
        <View style={styles.panel}>
          <Text style={styles.panelTitle}>
            {photoCount} photos — one PDF per {PHOTO_PDF_PART_SIZE}. Pick a part:
          </Text>
          <View style={styles.partRow}>
            {Array.from({ length: parts }, (_, i) => {
              const part = i + 1;
              const from = i * PHOTO_PDF_PART_SIZE + 1;
              const to = Math.min(photoCount, part * PHOTO_PDF_PART_SIZE);
              const isBusy = busy === 'pdf' && busyPart === part;
              const done = pdf?.part === part;
              return (
                <Pressable
                  key={part}
                  disabled={busy != null}
                  onPress={() => void makePdf(part)}
                  style={({ pressed }) => [
                    styles.partChip,
                    done && styles.partChipDone,
                    pressed && styles.pressed,
                  ]}>
                  {isBusy ? <ActivityIndicator size="small" color={colors.ocean} /> : null}
                  <Text style={styles.partChipText}>
                    {from}–{to}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {busy === 'pdf' ? (
        <Text style={styles.hint}>Building the PDF — this can take a few seconds…</Text>
      ) : null}

      {pdf ? (
        <View style={styles.panel}>
          <Text style={styles.panelTitle} numberOfLines={1}>
            {pdf.fileName}
          </Text>
          <Text style={styles.hint}>
            Photos {pdf.from}–{pdf.to} of {pdf.photoCount}. Link valid for 1 hour.
          </Text>
          <View style={styles.row}>
            {Platform.OS === 'web' ? (
              <>
                <SmallButton icon="download-outline" label="Download" onPress={() => void Linking.openURL(pdf.downloadUrl)} />
                <SmallButton icon="open-outline" label="Open" onPress={() => void Linking.openURL(pdf.url)} />
              </>
            ) : (
              <>
                <SmallButton icon="open-outline" label="Open" onPress={() => void viewDocument(pdf.url)} />
                <SmallButton icon="share-outline" label="Share / Save" onPress={() => void sharePdf(pdf)} />
              </>
            )}
          </View>
        </View>
      ) : null}

      {dropbox ? (
        <View style={styles.panel}>
          <Text style={styles.panelTitle}>
            {copied ? 'Link copied' : 'Dropbox link'}
            {dropbox.kind === 'folder' ? ' (DC Solar Dropbox sign-in needed)' : ''}
          </Text>
          <Text style={styles.link} selectable numberOfLines={2}>
            {dropbox.url}
          </Text>
          {dropbox.kind === 'folder' ? (
            <Text style={styles.hint}>
              Opens only for someone signed in to the DC Solar Dropbox account. A public share
              link needs the Dropbox sharing permission turned on (admin setup).
            </Text>
          ) : null}
          <View style={styles.row}>
            <SmallButton
              icon={copied ? 'checkmark' : 'copy-outline'}
              label={copied ? 'Copied' : 'Copy'}
              onPress={() => void copy(dropbox.url)}
            />
            <SmallButton icon="open-outline" label="Open" onPress={() => void Linking.openURL(dropbox.url)} />
            {Platform.OS !== 'web' ? (
              <SmallButton icon="share-outline" label="Share" onPress={() => void shareLink(dropbox.url)} />
            ) : null}
          </View>
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function ActionChip({
  icon,
  label,
  active,
  loading,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  active: boolean;
  loading: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.chip, active && styles.chipActive, pressed && styles.pressed]}>
      {loading ? (
        <ActivityIndicator size="small" color={colors.ocean} />
      ) : (
        <Ionicons name={icon} size={16} color={colors.ocean} />
      )}
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

function SmallButton({
  icon,
  label,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.small, pressed && styles.pressed]}>
      <Ionicons name={icon} size={15} color={colors.textOnAction} />
      <Text style={styles.smallText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingVertical: spacing.xs + 2,
    paddingHorizontal: spacing.md,
  },
  chipActive: {
    borderColor: colors.ocean,
  },
  chipText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.7,
  },
  panel: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  panelTitle: {
    color: colors.ink,
    fontSize: 14,
    fontWeight: '700',
  },
  partRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  partChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: spacing.xs + 2,
    paddingHorizontal: spacing.md,
  },
  partChipDone: {
    borderColor: colors.ocean,
  },
  partChipText: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
  },
  link: {
    color: colors.ocean,
    fontSize: 13,
  },
  hint: {
    color: colors.inkSoft,
    fontSize: 12,
    fontWeight: '600',
  },
  small: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.sun,
    borderRadius: radii.pill,
    paddingVertical: spacing.xs + 2,
    paddingHorizontal: spacing.md,
  },
  smallText: {
    color: colors.textOnAction,
    fontSize: 13,
    fontWeight: '800',
  },
  error: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '600',
  },
});
