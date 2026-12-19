import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { QrCode } from '@/components/QrCode';
import { AppText, Button, Card, Chip, Screen } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { useMyBrochureLink } from '@/lib/brochure';
import {
  buildVCard,
  CARD_FIELDS,
  clearSavedCard,
  defaultCard,
  loadSavedCard,
  saveCard,
  shareBrochureLink,
  shareCardFile,
  shareCardText,
  type BusinessCard,
  type ShareResult,
} from '@/lib/businessCard';
import { COMPANY_REVIEW_LINK } from '@/lib/company';
import { useRole } from '@/lib/role';
import { fetchMyLine } from '@/lib/salesHome';

type QrMode = 'contact' | 'website' | 'brochure' | 'review';

const QR_HINT: Record<QrMode, string> = {
  contact: 'Have them open their camera and point it here. They tap the banner and get "Create New Contact". Works with no signal.',
  website: 'Opens dcsolarkc.com on their phone.',
  brochure: 'Opens your personal service-plan brochure, with your name and number on it.',
  review: 'Opens the DC Solar KC Google review page so they can leave a review.',
};

/**
 * `/my-card` (2026-12-09) — the signed-in person's digital business card.
 * Everything it shares is built in `lib/businessCard.ts`; read its header for
 * why this is a QR + share sheet and not phone-to-phone tapping (that is
 * Apple's NameDrop, set up on the iPhone itself).
 *
 *   Card      what the other person will see
 *   QR        Save contact (vCard, offline) · Website · Brochure · Google review
 *   Send      contact file (.vcf with the logo), plain text, or the brochure link
 *   Edit      saved on this phone only
 */
export default function MyCardScreen() {
  const role = useRole();
  const brochure = useMyBrochureLink();
  const { width } = useWindowDimensions();

  const [base, setBase] = useState<BusinessCard | null>(null);
  const [card, setCard] = useState<BusinessCard | null>(null);
  const [draft, setDraft] = useState<BusinessCard | null>(null);
  const [mode, setMode] = useState<QrMode>('contact');
  const [busy, setBusy] = useState<'file' | 'text' | 'brochure' | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!role) return;
    let cancelled = false;
    void (async () => {
      const [line, saved] = await Promise.all([fetchMyLine(), loadSavedCard(role.email)]);
      if (cancelled) return;
      const fresh = defaultCard(role, line);
      setBase(fresh);
      setCard({ ...fresh, ...(saved ?? {}) });
    })();
    return () => {
      cancelled = true;
    };
  }, [role]);

  const qrValue = useMemo(() => {
    if (!card) return '';
    if (mode === 'website') return /^https?:\/\//i.test(card.website) ? card.website : `https://${card.website || 'dcsolarkc.com'}`;
    if (mode === 'brochure') return brochure;
    if (mode === 'review') return COMPANY_REVIEW_LINK;
    return buildVCard(card);
  }, [card, mode, brochure]);

  const qrSize = Math.min(width - spacing.lg * 2 - spacing.lg * 2, 280);

  const report = (result: ShareResult, what: string) => {
    if (!result.ok) setNote(result.message);
    else if (result.how === 'downloaded') setNote('Contact file downloaded — attach it to a text or email.');
    else if (result.how === 'copied') setNote(`${what} copied — paste it into a text or email.`);
    else setNote(null);
  };

  const send = async (kind: 'file' | 'text' | 'brochure') => {
    if (!card) return;
    setBusy(kind);
    setNote(null);
    if (kind === 'brochure') report(await shareBrochureLink(card, brochure), 'Brochure link');
    else report(kind === 'file' ? await shareCardFile(card) : await shareCardText(card), 'Card');
    setBusy(null);
  };

  const saveDraft = async () => {
    if (!draft || !role) return;
    const ok = await saveCard(role.email, draft);
    setCard(draft);
    setDraft(null);
    setNote(ok ? 'Saved on this phone.' : 'Could not save on this phone — the card is updated until you leave this screen.');
  };

  const resetDraft = async () => {
    if (!base || !role) return;
    await clearSavedCard(role.email);
    setCard(base);
    setDraft(null);
    setNote('Back to the details from your DC Solar account.');
  };

  if (!card) {
    return (
      <Screen contentContainerStyle={styles.loading}>
        <ActivityIndicator color={colors.olive} />
      </Screen>
    );
  }

  if (draft) {
    return (
      <Screen contentContainerStyle={styles.content}>
        <AppText variant="heading">Edit your card</AppText>
        <AppText variant="caption" color={colors.textSecondary}>
          Saved on this phone only. Leave a line blank to leave it off the card.
        </AppText>
        <Card style={styles.form}>
          {CARD_FIELDS.map((f) => (
            <View key={f.key} style={styles.field}>
              <AppText variant="caption" color={colors.textSecondary}>
                {f.label}
              </AppText>
              <TextInput
                value={draft[f.key]}
                onChangeText={(v) => setDraft({ ...draft, [f.key]: v })}
                placeholder={f.placeholder}
                placeholderTextColor={colors.textSecondary}
                keyboardType={f.keyboard ?? 'default'}
                autoCapitalize={f.keyboard === 'email-address' || f.keyboard === 'url' ? 'none' : 'words'}
                autoCorrect={false}
                style={styles.input}
              />
            </View>
          ))}
        </Card>
        <Button label="Save" icon="checkmark" onPress={() => void saveDraft()} />
        <Button label="Cancel" variant="secondary" onPress={() => setDraft(null)} />
        <Button label="Reset to my account details" variant="ghost" onPress={() => void resetDraft()} />
      </Screen>
    );
  }

  const rows: { icon: keyof typeof Ionicons.glyphMap; text: string }[] = [
    { icon: 'call', text: card.phone },
    { icon: 'phone-portrait', text: card.cell },
    { icon: 'mail', text: card.email },
    { icon: 'globe', text: card.website },
    { icon: 'location', text: card.location },
  ].filter((r) => r.text.trim()) as { icon: keyof typeof Ionicons.glyphMap; text: string }[];

  return (
    <Screen contentContainerStyle={styles.content}>
      {/* The card itself — what the other person is getting. */}
      <View style={styles.bizCard}>
        <View style={styles.goldRule} />
        <Image source={require('@/assets/images/logo.png')} style={styles.logo} contentFit="contain" />
        <View style={styles.who}>
          <AppText variant="title" color={colors.olive}>
            {card.name || 'Your name'}
          </AppText>
          <AppText variant="bodyStrong" color={colors.accentBrass}>
            {[card.title, card.company].filter((s) => s.trim()).join(' · ')}
          </AppText>
        </View>
        <View style={styles.thinRule} />
        <View style={styles.rows}>
          {rows.map((r) => (
            <View key={r.icon} style={styles.row}>
              <Ionicons name={r.icon} size={16} color={colors.olive} />
              <AppText variant="body" color={colors.textPrimary} style={styles.rowText}>
                {r.text}
              </AppText>
            </View>
          ))}
        </View>
      </View>

      {/* Scan to save. */}
      <Card style={styles.qrCard}>
        <View style={styles.modes}>
          <Chip label="Save contact" icon="person-add" tone="olive" selected={mode === 'contact'} onPress={() => setMode('contact')} />
          <Chip label="Website" icon="globe" tone="olive" selected={mode === 'website'} onPress={() => setMode('website')} />
          <Chip label="Brochure" icon="document-text" tone="olive" selected={mode === 'brochure'} onPress={() => setMode('brochure')} />
          <Chip label="Google review" icon="star" tone="olive" selected={mode === 'review'} onPress={() => setMode('review')} />
        </View>
        <View style={styles.qrTile}>
          <QrCode value={qrValue} size={qrSize} color={colors.oliveDeep} />
        </View>
        <AppText variant="caption" align="center" color={colors.textSecondary}>
          {QR_HINT[mode]}
        </AppText>
      </Card>

      <Button
        label="Send contact card"
        icon="share-outline"
        size="lg"
        loading={busy === 'file'}
        onPress={() => void send('file')}
      />
      <Button label="Send as a text" icon="chatbubble-ellipses" variant="secondary" loading={busy === 'text'} onPress={() => void send('text')} />
      <Button label="Send brochure" icon="document-text" variant="secondary" loading={busy === 'brochure'} onPress={() => void send('brochure')} />
      {note ? (
        <AppText variant="caption" align="center" color={colors.textSecondary}>
          {note}
        </AppText>
      ) : null}
      <Button label="Edit card" icon="create-outline" variant="ghost" onPress={() => setDraft(card)} />
      <AppText variant="caption" align="center" color={colors.textSecondary}>
        "Send contact card" sends a contact file with the DC Solar logo — AirDrop, Messages or Mail. They tap it to save you.
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  content: { padding: spacing.lg, gap: spacing.md, maxWidth: 520, width: '100%', alignSelf: 'center' },
  bizCard: {
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  goldRule: { height: 6, backgroundColor: colors.sun },
  logo: { height: 64, marginHorizontal: spacing.lg, marginTop: spacing.sm },
  who: { paddingHorizontal: spacing.lg, gap: 2 },
  thinRule: { height: 1, backgroundColor: colors.gold, opacity: 0.5, marginHorizontal: spacing.lg },
  rows: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rowText: { flexShrink: 1 },
  qrCard: { alignItems: 'center', gap: spacing.md },
  modes: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm },
  qrTile: { backgroundColor: '#FFFFFF', borderRadius: radii.sm, padding: spacing.xs },
  form: { gap: spacing.md },
  field: { gap: 4 },
  input: {
    backgroundColor: colors.surfaceSunk,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    color: colors.textPrimary,
    fontSize: 15,
  },
});
