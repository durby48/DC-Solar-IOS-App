import { Image } from 'expo-image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { PropertyArt } from '@/components/PropertyArt';
import { AnimatedPressable, AppText, Button, Card, SectionHeader } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import {
  fetchArtworkUrl,
  fetchJobArtwork,
  generateArtwork,
  isArtworkWorking,
  type JobArtwork as ArtworkRow,
} from '@/lib/artwork';
import { fetchJobPhotos, getPhotoUrl, type JobPhoto } from '@/lib/data';
import { type Job } from '@/lib/types';

/**
 * Admin-only "Property artwork" card on the job screen.
 *
 * The artwork is the cartoon picture used as this job's pipeline-card
 * background. Two ways to set it:
 *   • Generate from the address — Street View photo → Gemini cartoon.
 *   • Use one of the job's own photos — for addresses Street View can't see,
 *     or when the Street View shot is of the wrong house.
 *
 * The parent gates on isAdmin. Everything degrades quietly: if the edge
 * function has no GOOGLE_API_KEY yet, the error surfaces here as plain text
 * and the pipeline keeps showing the drawn fallback illustration.
 *
 * 2026-08-22 restyle: `Card`, `Button` and `AppText` replace the local
 * card/sun-button/outline-button/hint styles. The live preview is untouched —
 * it has to keep looking exactly like the pipeline card it stands for.
 */
export function JobArtwork({ job }: { job: Job }) {
  const [row, setRow] = useState<ArtworkRow | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [photos, setPhotos] = useState<JobPhoto[]>([]);
  const [photoUrls, setPhotoUrls] = useState<Map<string, string>>(new Map());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null,
  );

  /** True from a Generate press until the server reports back (or 4 minutes pass). */
  const [waiting, setWaiting] = useState(false);
  const waitStarted = useRef(0);

  const load = useCallback(async () => {
    const rows = await fetchJobArtwork();
    const mine = rows.get(job.id) ?? null;
    setRow(mine);
    // A failed or running redraw keeps showing the previous picture.
    setUrl(mine?.artPath ? await fetchArtworkUrl(job.id) : null);
    return mine;
  }, [job.id]);

  useEffect(() => {
    load();
  }, [load]);

  const working = waiting || isArtworkWorking(row);

  // Poll while the queue works on this job (2026-12-07: generation is queued,
  // not run inside the request).
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(async () => {
      const mine = await load();
      if (!waiting) return;
      const since = waitStarted.current;
      const attemptAt = mine?.lastAttemptAt ? new Date(mine.lastAttemptAt).getTime() : 0;
      const finished = attemptAt >= since - 5_000 && !isArtworkWorking(mine) && mine?.lastStage != null;
      if (finished || Date.now() - since > 4 * 60_000) {
        setWaiting(false);
        if (finished) {
          setStatus(
            mine?.lastStage === 'done'
              ? { kind: 'success', message: 'Artwork created.' }
              : { kind: 'error', message: mine?.lastCause ?? 'The last attempt failed.' },
          );
        } else {
          setStatus({ kind: 'error', message: 'Still not finished after 4 minutes — check the art queue (Card catalog → Art queue).' });
        }
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [working, waiting, load]);

  const openPicker = useCallback(async () => {
    setStatus(null);
    setPickerOpen((open) => !open);
    if (photos.length > 0) return;
    const result = await fetchJobPhotos(job.id);
    if (result.status !== 'ok') return;
    setPhotos(result.photos);
    const urls = new Map<string, string>();
    await Promise.all(
      result.photos.map(async (photo) => {
        const signed = await getPhotoUrl(photo.storage_path);
        if (signed) urls.set(photo.id, signed);
      }),
    );
    setPhotoUrls(urls);
  }, [job.id, photos.length]);

  const run = useCallback(
    async (options: { photoPath?: string; force?: boolean }) => {
      setBusy(true);
      setStatus(null);
      const result = await generateArtwork(job.id, options);
      setBusy(false);
      if (result.ok) {
        setPickerOpen(false);
        if (result.queued) {
          waitStarted.current = Date.now();
          setWaiting(true);
          setStatus(null);
        } else {
          setStatus({
            kind: 'success',
            message: result.cached ? 'Artwork already up to date.' : 'Artwork created.',
          });
        }
        await load();
      } else {
        setStatus({ kind: 'error', message: result.message });
      }
    },
    [job.id, load],
  );

  const hasAddress = Boolean(job.address && job.address.trim().length > 0);
  // The exact cause of the most recent attempt, when it failed.
  const lastFailure =
    row && row.lastStage && row.lastStage !== 'done'
      ? row.lastCause
      : row?.status === 'failed'
        ? (row.error ?? 'Last attempt failed (no cause recorded).')
        : null;
  const lastWhen = row?.lastAttemptAt ? new Date(row.lastAttemptAt).toLocaleString() : null;

  return (
    <>
      <SectionHeader title="Property artwork" icon="color-wand" style={styles.section} />
      <Card style={styles.card}>
        {/* Live preview of exactly what the pipeline card will show. */}
        <View style={styles.preview}>
          <PropertyArt seed={job.id} imageUrl={url} radius={radii.sm} />
          <View style={styles.previewLabelWrap}>
            <AppText variant="bodyStrong">
              {url ? 'Cartoon of this property' : 'Placeholder illustration'}
            </AppText>
            <AppText variant="caption" color={colors.textSecondary}>
              {working
                ? 'Working… drawing a new picture (the current one stays until it is ready).'
                : url
                  ? `From ${row?.source === 'photo' ? 'a photo' : 'Street View'}`
                  : row?.status === 'failed'
                    ? 'No artwork — the last attempt failed (cause below).'
                    : 'No artwork generated yet'}
            </AppText>
          </View>
        </View>

        <View style={styles.buttonRow}>
          <Button
            label={url ? 'Regenerate from address' : 'Generate from address'}
            onPress={() => void run({ force: true })}
            icon="color-wand"
            loading={busy || working}
            disabled={!hasAddress || working}
            style={styles.grow}
          />
          <Button
            label="Use a photo"
            onPress={() => void openPicker()}
            variant="secondary"
            icon="images"
            disabled={busy || working}
          />
        </View>

        {!working && lastFailure ? (
          <AppText variant="caption" color={colors.danger}>
            Last attempt failed{lastWhen ? ` (${lastWhen})` : ''}: {lastFailure}
          </AppText>
        ) : null}

        {!hasAddress ? (
          <AppText variant="caption" color={colors.textMuted}>
            This job has no address, so Street View can&apos;t find it. Upload a photo of the
            property and pick it with “Use a photo”.
          </AppText>
        ) : null}

        {pickerOpen ? (
          photos.length === 0 ? (
            <AppText variant="caption" color={colors.textMuted}>
              No photos on this job yet — add one in the Photos section above, then come back.
            </AppText>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.photoRow}>
                {photos.map((photo) => {
                  const signed = photoUrls.get(photo.id);
                  return (
                    <AnimatedPressable
                      key={photo.id}
                      onPress={() => void run({ photoPath: photo.storage_path, force: true })}
                      disabled={busy || working}
                      haptic="tapMedium"
                      accessibilityRole="button"
                      accessibilityLabel="Use this photo for the artwork"
                      style={styles.photoTile}>
                      {signed ? (
                        <Image
                          source={{ uri: signed }}
                          style={styles.photoImage}
                          contentFit="cover"
                        />
                      ) : (
                        <View style={styles.photoImage} />
                      )}
                    </AnimatedPressable>
                  );
                })}
              </View>
            </ScrollView>
          )
        ) : null}

        {status ? (
          <AppText
            variant="caption"
            align="center"
            color={status.kind === 'error' ? colors.danger : colors.success}>
            {status.message}
          </AppText>
        ) : null}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: spacing.sm,
  },
  card: {
    gap: spacing.sm,
  },
  preview: {
    height: 120,
    borderRadius: radii.sm,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    backgroundColor: colors.surfaceSunk,
  },
  previewLabelWrap: {
    padding: spacing.sm,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  grow: {
    flexGrow: 1,
    flexShrink: 1,
  },
  photoRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  photoTile: {
    width: 78,
    height: 58,
    borderRadius: radii.sm,
    overflow: 'hidden',
    backgroundColor: colors.surfaceSunk,
  },
  photoImage: {
    width: '100%',
    height: '100%',
  },
});
