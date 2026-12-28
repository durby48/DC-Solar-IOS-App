import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, crmBrand, intakeColors, radii, spacing } from '@/constants/theme';
import { convertLeadToCustomer } from '@/lib/crm';
import { type WorkspaceRecord } from '@/lib/crmWorkspace';
import { getDocumentUrl } from '@/lib/data';
import { isInquiry, parseIntake } from '@/lib/leadIntake';
import { fetchProjections, regenerateProjectionPdf, type Projection } from '@/lib/leads';
import { viewDocument } from '@/lib/pdf';

/**
 * What the lead told us, inside the Lead section (2026-12-28, Devon). It used
 * to sit on a page of its own behind the arrow beside the call button. The
 * form answers show here for everyone who can see the lead; projections and
 * Convert are the admins' side, as they were on that page.
 */

function money(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** `form`: a question off their form (black), and whether the answer is theirs (green). */
function Row({ label, value, form = false, theirs = false }: { label: string; value: string; form?: boolean; theirs?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.label, form && styles.question]}>{label}</Text>
      <Text style={[styles.value, form && styles.question, theirs && styles.answer]} selectable>
        {value}
      </Text>
    </View>
  );
}

export function IntakeAnswers({ record, canEdit }: { record: WorkspaceRecord; canEdit: boolean }) {
  const router = useRouter();
  const lead = record.lead;
  if (!lead) return null;
  const { answers, text } = parseIntake(lead.notes);
  const inquiry = isInquiry(lead.notes);
  const received = day(lead.created_at);
  const consent = day(lead.sms_opt_in_at);
  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <Text style={styles.heading}>Intake</Text>
        {canEdit ? (
          <Pressable
            onPress={() => router.push({ pathname: '/leads/[id]', params: { id: record.id } } as never)}
            hitSlop={8}
            accessibilityRole="link"
            style={({ pressed }) => pressed && styles.pressed}>
            <Text style={styles.link}>Edit</Text>
          </Pressable>
        ) : null}
      </View>
      {lead.source ? <Row label="Source" value={lead.source} /> : null}
      {received ? <Row label={lead.source_ref ? 'Received' : 'Added'} value={received} /> : null}
      {answers.map((a, i) => (
        <Row key={`${i}:${a.question}`} label={a.question} value={a.answer} form={inquiry} theirs={inquiry && a.theirs} />
      ))}
      {text.map((t, i) => (
        <Text key={i} style={styles.text} selectable>
          {t}
        </Text>
      ))}
      {lead.installer ? <Row label="Original installer" value={lead.installer} /> : null}
      {consent ? (
        <Row label="Text consent" value={`Opted in ${consent} · ${lead.sms_opt_in_source?.split('@')[0] ?? 'form'}`} />
      ) : null}
    </View>
  );
}

/** Pre-estimate PDFs and turning the lead into a customer. Admins only. */
export function LeadConversion({
  record,
  onConverted,
}: {
  record: WorkspaceRecord;
  onConverted: (customerId: string) => void;
}) {
  const router = useRouter();
  const [projections, setProjections] = useState<Projection[]>([]);
  const [opening, setOpening] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [converting, setConverting] = useState<'customer' | 'project' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const leadId = record.id;

  const load = useCallback(async () => setProjections(await fetchProjections(leadId)), [leadId]);

  useEffect(() => {
    let live = true;
    setProjections([]);
    setAsking(false);
    setError(null);
    void fetchProjections(leadId).then((rows) => {
      if (live) setProjections(rows);
    });
    return () => {
      live = false;
    };
  }, [leadId]);

  const open = async (p: Projection) => {
    if (!record.lead) return;
    setOpening(p.id);
    setError(null);
    let path = p.document_path;
    if (!path) {
      // The PDF failed when it was created: render it now.
      const made = await regenerateProjectionPdf(p, record.lead);
      if (made.ok) {
        path = made.path;
        void load();
      } else {
        setError(made.message);
      }
    }
    if (path) {
      const url = await getDocumentUrl(path, 1);
      if (!url || !(await viewDocument(url))) setError('Could not open the PDF. Please try again.');
    }
    setOpening(null);
  };

  const convert = async (createJob: boolean) => {
    setConverting(createJob ? 'project' : 'customer');
    setError(null);
    const result = await convertLeadToCustomer(leadId, { createJob });
    setConverting(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onConverted(result.customerId);
  };

  const done = record.lead?.status === 'won' || Boolean(record.lead?.converted_job_id);

  return (
    <View style={styles.block}>
      <View style={styles.head}>
        <Text style={styles.heading}>Projections{projections.length ? ` · ${projections.length}` : ''}</Text>
        <Pressable
          onPress={() => router.push({ pathname: '/leads/[id]', params: { id: leadId } } as never)}
          hitSlop={8}
          accessibilityRole="link"
          style={({ pressed }) => pressed && styles.pressed}>
          <Text style={styles.link}>New projection</Text>
        </Pressable>
      </View>
      {projections.length === 0 ? <Text style={styles.muted}>None yet. A projection is a pre-estimate PDF.</Text> : null}
      {projections.map((p) => (
        <Pressable
          key={p.id}
          onPress={() => void open(p)}
          disabled={opening !== null}
          accessibilityLabel={`Open projection ${p.number}`}
          style={({ pressed }) => [styles.projection, pressed && styles.pressed]}>
          <Ionicons name="document-text-outline" size={15} color={crmBrand.fg} />
          <Text style={styles.projectionText} numberOfLines={1}>
            {p.number} · {money(p.total)}
          </Text>
          {opening === p.id ? (
            <ActivityIndicator size="small" color={crmBrand.fg} />
          ) : (
            <Text style={styles.muted}>{day(p.created_at)}</Text>
          )}
        </Pressable>
      ))}

      {done ? null : asking ? (
        <View style={styles.confirm}>
          <Text style={styles.confirmText}>
            Make {record.name} a customer? The lead is marked Won and its texts, notes and tasks move over.
          </Text>
          <Pressable
            onPress={() => void convert(true)}
            disabled={converting !== null}
            style={({ pressed }) => [styles.primary, (pressed || converting !== null) && styles.pressed]}>
            {converting === 'project' ? (
              <ActivityIndicator size="small" color={colors.textOnAction} />
            ) : (
              <Text style={styles.primaryText}>Convert and create project</Text>
            )}
          </Pressable>
          <Pressable
            onPress={() => void convert(false)}
            disabled={converting !== null}
            style={({ pressed }) => [styles.secondary, (pressed || converting !== null) && styles.pressed]}>
            {converting === 'customer' ? (
              <ActivityIndicator size="small" color={crmBrand.fg} />
            ) : (
              <Text style={styles.secondaryText}>Convert, no project yet</Text>
            )}
          </Pressable>
          <Pressable onPress={() => setAsking(false)} disabled={converting !== null} hitSlop={6} style={styles.cancel}>
            <Text style={styles.muted}>Cancel</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable onPress={() => setAsking(true)} style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}>
          <Text style={styles.secondaryText}>Convert to customer</Text>
        </Pressable>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.sm + 2, marginTop: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heading: { color: crmBrand.fg, fontSize: 13, fontWeight: '800' },
  link: { color: colors.accentBrass, fontSize: 12, fontWeight: '800' },
  row: { gap: 1 },
  label: { color: colors.textMuted, fontSize: 11, fontWeight: '600', lineHeight: 15 },
  value: { color: colors.ink, fontSize: 14, fontWeight: '600', lineHeight: 19 },
  question: { color: intakeColors.question },
  answer: { color: intakeColors.answer },
  text: { color: colors.ink, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  muted: { color: colors.textMuted, fontSize: 12, fontWeight: '600' },
  projection: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2, minHeight: 30 },
  projectionText: { flex: 1, color: colors.ink, fontSize: 13, fontWeight: '700' },
  confirm: { gap: spacing.sm, backgroundColor: colors.canvas, borderRadius: radii.sm, padding: spacing.sm + 2 },
  confirmText: { color: colors.ink, fontSize: 13, fontWeight: '600', lineHeight: 18 },
  primary: { minHeight: 36, borderRadius: radii.pill, backgroundColor: colors.sun, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  secondary: {
    minHeight: 36,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: crmBrand.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { color: crmBrand.fg, fontSize: 13, fontWeight: '800' },
  cancel: { alignSelf: 'center', paddingVertical: 2 },
  error: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
