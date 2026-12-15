import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { fetchPublicPlans, fetchRepContact, type PublicPlan } from '@/lib/brochure';
import { formatPhone } from '@/lib/comms';
import { fetchArtUrls, TIER_ART, type ArtKey } from '@/lib/marketingArt';
import { COMPANY_PHONE } from '@/lib/company';

/**
 * `/brochure` — the customer brochure (2026-10-07). PUBLIC: a customer opens
 * it from a rep's text without signing in. `?rep=<slug>` puts that rep's name
 * and DC Solar number on it (public_rep_contact); without it, the company
 * number. Plans come from public_service_plans(), so prices and "what's
 * included" update with CRM Settings → Service plans.
 *
 * Deliberately LIGHT: it is marketing for customers. Colours are the truck
 * wrap's "Evergreen & Dark Gold" (2026-12-08) — evergreen headings and
 * buttons, gold accents, the sage + gold bed stripe under the hero. On a computer, "Save as PDF" prints it — the same content as
 * a printable brochure for email or leaving behind.
 *
 * Claims are kept to what is true today; the "About" copy and photos are
 * placeholders until Carson and Devon supply them.
 */
// Truck-wrap palette (mirrors constants/theme.ts; kept local so the public page stands alone).
const INK = '#1F2A24';
const SOFT = '#3E4A42';
const EVERGREEN = '#1F4D36';
const SAGE = '#6E8F58';
const CHECK = '#4A6B3B';
const GOLD = '#94702C';
const GOLD_TEXT = '#7A5C22';
const CREAM = '#F6F0E1';
const CARD = '#FFFDF7';
const TINT = '#EEF2E8';
const LINE = '#E3D9C3';
// Tier metals: a bright edge for the card top, a darker shade that reads as text on white.
const TIER_TINT: Record<string, string> = { bronze: '#B87333', silver: '#8A97A3', gold: '#C9A55C' };
const TIER_TEXT: Record<string, string> = { bronze: '#8A5326', silver: '#56636D', gold: GOLD_TEXT };

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;
}

export default function BrochurePage() {
  const { rep } = useLocalSearchParams<{ rep?: string }>();
  const { width } = useWindowDimensions();
  const wide = width >= 820;
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const [contact, setContact] = useState<{ name: string; phone: string | null } | null>(null);
  const [art, setArt] = useState<Partial<Record<ArtKey, string>>>({});

  useEffect(() => {
    void fetchPublicPlans().then(setPlans);
    void fetchArtUrls(['script-hero', 'shield-program', 'shield-bronze', 'shield-silver', 'shield-gold'], 960).then(setArt);
    if (typeof rep === 'string' && rep) void fetchRepContact(rep).then(setContact);
  }, [rep]);

  const phone = contact?.phone ? formatPhone(contact.phone) : COMPANY_PHONE;
  const digits = (contact?.phone ?? COMPANY_PHONE).replace(/[^0-9+]/g, '');
  const firstName = contact?.name?.split(' ')[0];

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: 'DC Solar service plans', headerShown: false }} />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.hero}>
          {/* DC Solar's own imagery (2026-10-12): the Gemini-drawn hail-check scene with
              the DC Solar van; the login still paints first and stays if it fails. */}
          <Image
            source={art['script-hero'] ? { uri: art['script-hero'] } : require('@/assets/images/login-solarflow.jpg')}
            placeholder={require('@/assets/images/login-solarflow.jpg')}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            transition={200}
          />
          <View style={styles.heroShade} />
          <View style={[styles.inner, styles.heroInner]}>
            {/* The evergreen + gold lockup (2026-12-08 logo pack), on a light plate so it reads on the photo. */}
            <View style={styles.logoPlate}>
              <Image source={require('@/assets/images/logo.png')} style={styles.logo} contentFit="contain" />
            </View>
            <Text style={styles.heroTitle}>Keep your solar working like day one.</Text>
            <Text style={styles.heroSub}>Solar Shield: yearly protection for your solar, from your local Kansas City team.</Text>
          </View>
        </View>
        {/* The truck-bed stripe: sage over gold. */}
        <View style={styles.stripeSage} />
        <View style={styles.stripeGold} />

        <View style={styles.inner}>
          <View style={[styles.contact, wide && styles.row]}>
            <View style={styles.flex}>
              <Text style={styles.contactLabel}>{contact ? 'Your DC Solar contact' : 'Questions? Call or text us'}</Text>
              <Text style={styles.contactName}>{contact?.name ?? 'DC Solar'}</Text>
              <Text style={styles.contactPhone}>{phone}</Text>
            </View>
            <View style={[styles.contactButtons, !wide && styles.contactButtonsNarrow]}>
              <Pressable onPress={() => void Linking.openURL(`tel:${digits}`)} style={styles.primary}>
                <Ionicons name="call" size={16} color={CARD} />
                <Text style={styles.primaryText}>Call{firstName ? ` ${firstName}` : ''}</Text>
              </Pressable>
              <Pressable onPress={() => void Linking.openURL(`sms:${digits}`)} style={styles.secondary}>
                <Ionicons name="chatbubble" size={16} color={EVERGREEN} />
                <Text style={styles.secondaryText}>Text</Text>
              </Pressable>
            </View>
          </View>

          <Text style={styles.h2}>Why service matters</Text>
          <View style={[styles.grid, wide && styles.row]}>
            {[
              ['sunny', 'Dirt cuts output', 'Dust, pollen, bird droppings and debris build up on panels and lower how much power they make.'],
              ['construct', 'Small problems hide', 'A loose connection or a failing inverter can go unnoticed for months while the system underproduces.'],
              ['shield-checkmark', 'Protect your investment', 'A yearly check keeps the system you paid for working the way it should.'],
            ].map(([icon, title, body]) => (
              <View key={title} style={[styles.tile, wide && styles.flex]}>
                <Ionicons name={icon as 'sunny'} size={22} color={GOLD} />
                <Text style={styles.tileTitle}>{title}</Text>
                <Text style={styles.tileBody}>{body}</Text>
              </View>
            ))}
          </View>

          <Text style={styles.h2}>What we do on a visit</Text>
          <View style={styles.list}>
            {[
              'Voltage and current readings on every string',
              'Thermal imaging to find hot spots',
              'Inspect the panels, racking, wiring and inverter',
              'Your Solar Health Report: photos, readings and roof documents for your roofer',
            ].map((t) => (
              <View key={t} style={styles.listRow}>
                <Ionicons name="checkmark-circle" size={18} color={CHECK} />
                <Text style={styles.listText}>{t}</Text>
              </View>
            ))}
          </View>

          {/* The plans are sold as the Solar Shield program (2026-10-12), with
              Gemini-drawn art per tier (marketing-art). */}
          <Text style={styles.addOn}>
            Panel cleaning is an optional add-on, discounted by plan: 5% with Bronze, 10% with Silver, 15% with Gold —
            the same discount as panel removal & reinstall.
          </Text>

          <Text style={styles.h2}>The Solar Shield program</Text>
          <Text style={styles.kicker}>Yearly protection for your solar, powered by DC Solar. Pick Bronze, Silver or Gold.</Text>
          {art['shield-program'] ? (
            <Image source={{ uri: art['shield-program'] }} style={styles.banner} contentFit="cover" transition={150} />
          ) : null}
          <View style={[styles.grid, wide && styles.row]}>
            {plans.map((p) => (
              <View key={p.tier} style={[styles.plan, { borderTopColor: TIER_TINT[p.tier] ?? GOLD }, wide && styles.flex]}>
                {art[TIER_ART[p.tier as keyof typeof TIER_ART]] ? (
                  <Image source={{ uri: art[TIER_ART[p.tier as keyof typeof TIER_ART]] }} style={styles.tierArt} contentFit="cover" transition={150} />
                ) : null}
                <Text style={[styles.planName, { color: TIER_TEXT[p.tier] ?? EVERGREEN }]}>Solar Shield {p.label}</Text>
                <Text style={styles.planPrice}>
                  {dollars(p.amountCents)}
                  <Text style={styles.planPer}> / year for homes</Text>
                </Text>
                {p.commercial ? (
                  <Text style={styles.business}>
                    Businesses: {dollars(p.commercial.amountCents)} / year,{' '}
                    {p.commercial.maxPanels ? `up to ${p.commercial.maxPanels} panels` : 'any size system'}
                  </Text>
                ) : null}
                {(p.includes ?? '')
                  .split('\n')
                  .map((l) => l.trim().replace(/^[-•✓]\s*/, ''))
                  .filter(Boolean)
                  .map((l) => (
                    <View key={l} style={styles.listRow}>
                      <Ionicons name="checkmark" size={16} color={CHECK} />
                      <Text style={styles.listText}>{l}</Text>
                    </View>
                  ))}
                {!p.includes ? <Text style={styles.tileBody}>Ask us what&apos;s included.</Text> : null}
              </View>
            ))}
          </View>

          <Text style={styles.h2}>How it works</Text>
          <View style={styles.list}>
            {[
              'Pick a plan and book your first visit.',
              'Save a card securely — nothing is charged until after your first visit.',
              'Your plan renews yearly, with a 2-year agreement. Cancelling early costs a flat $250.',
            ].map((t, i) => (
              <View key={t} style={styles.listRow}>
                <Text style={styles.step}>{i + 1}</Text>
                <Text style={styles.listText}>{t}</Text>
              </View>
            ))}
          </View>

          <Text style={styles.h2}>About DC Solar</Text>
          <Text style={styles.about}>
            DC Solar is a local Kansas City solar team. We install and take care of solar systems for homes and businesses
            around KC.
          </Text>

          {Platform.OS === 'web' ? (
            <Pressable
              onPress={() => (globalThis as unknown as { print?: () => void }).print?.()}
              style={[styles.secondary, styles.printButton]}
              accessibilityLabel="Save as PDF">
              <Ionicons name="download-outline" size={16} color={EVERGREEN} />
              <Text style={styles.secondaryText}>Save as PDF</Text>
            </Pressable>
          ) : null}
          <Text style={styles.footer}>DC Solar · Kansas City · {phone}</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: CREAM },
  scroll: { paddingBottom: 40 },
  inner: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 22, gap: 16 },
  hero: { height: 340, justifyContent: 'flex-end', overflow: 'hidden' },
  heroShade: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(18,51,36,0.62)' },
  heroInner: { paddingBottom: 56, gap: 12 },
  logoPlate: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    marginBottom: 4,
  },
  logo: { width: 150, height: 54 },
  stripeSage: { height: 6, backgroundColor: SAGE },
  stripeGold: { height: 9, backgroundColor: GOLD },
  heroTitle: { color: '#fff', fontSize: 30, fontWeight: '800', lineHeight: 36 },
  heroSub: { color: 'rgba(255,255,255,0.92)', fontSize: 16, fontWeight: '500', lineHeight: 23 },
  // The rep's card: clearly its own block — card fill, evergreen border,
  // a real shadow (Carson: the first version was hard to see).
  contact: {
    marginTop: -28,
    backgroundColor: CARD,
    borderRadius: 16,
    padding: 22,
    gap: 18,
    borderWidth: 2,
    borderColor: EVERGREEN,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  row: { flexDirection: 'row', alignItems: 'stretch', gap: 14 },
  flex: { flex: 1 },
  contactLabel: { color: GOLD_TEXT, fontSize: 12, fontWeight: '800', textTransform: 'uppercase', letterSpacing: 0.6 },
  contactName: { color: EVERGREEN, fontSize: 24, fontWeight: '800', marginTop: 4 },
  contactPhone: { color: INK, fontSize: 18, fontWeight: '700' },
  contactButtons: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  contactButtonsNarrow: { alignSelf: 'stretch' },
  primary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: EVERGREEN, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12 },
  primaryText: { color: CARD, fontSize: 15, fontWeight: '800' },
  secondary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: CARD, borderWidth: 1.5, borderColor: EVERGREEN, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12 },
  secondaryText: { color: EVERGREEN, fontSize: 15, fontWeight: '800' },
  // Clear separation between sections, a little room under each heading.
  h2: { color: EVERGREEN, fontSize: 22, fontWeight: '800', marginTop: 30, marginBottom: 2 },
  grid: { gap: 14 },
  tile: { backgroundColor: TINT, borderRadius: 14, padding: 18, gap: 8, borderWidth: 1, borderColor: '#D6E0CF' },
  tileTitle: { color: INK, fontSize: 16, fontWeight: '800' },
  tileBody: { color: SOFT, fontSize: 14, lineHeight: 21 },
  list: { gap: 12 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  listText: { flex: 1, color: INK, fontSize: 15, lineHeight: 21 },
  step: { width: 22, height: 22, borderRadius: 11, backgroundColor: EVERGREEN, color: CARD, textAlign: 'center', fontWeight: '800', lineHeight: 22, overflow: 'hidden' },
  plan: {
    backgroundColor: CARD,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: LINE,
    borderTopWidth: 6,
    padding: 18,
    gap: 10,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  planName: { fontSize: 18, fontWeight: '800' },
  addOn: { color: SOFT, fontSize: 14, lineHeight: 21, fontStyle: 'italic' },
  business: { color: INK, fontSize: 14, fontWeight: '700', marginTop: -4 },
  kicker: { color: SOFT, fontSize: 15, lineHeight: 22, marginTop: -8 },
  banner: { width: '100%', aspectRatio: 16 / 9, borderRadius: 14, backgroundColor: TINT },
  tierArt: { width: '100%', maxWidth: 260, alignSelf: 'center', aspectRatio: 4 / 5, borderRadius: 10, backgroundColor: TINT },
  planPrice: { color: INK, fontSize: 28, fontWeight: '800' },
  planPer: { color: SOFT, fontSize: 15, fontWeight: '600' },
  about: { color: SOFT, fontSize: 15, lineHeight: 23 },
  printButton: { alignSelf: 'flex-start', marginTop: 24 },
  footer: { color: SOFT, fontSize: 12, marginTop: 28, textAlign: 'center' },
});
