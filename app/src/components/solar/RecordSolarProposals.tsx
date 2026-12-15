import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { type WorkspaceRecord } from '@/lib/crmWorkspace';
import { formatMoney } from '@/lib/solar/finance';
import { createProposal, fetchProposals, STATUS_LABEL, type NewProposalSource, type ProposalListItem } from '@/lib/solar/proposals';

/**
 * Solar proposals on a lead's / customer's detail panel (2026-12-14): the
 * ones linked to this record, and "New" — which creates a proposal prefilled
 * with the record's name, address and map pin, then opens the editor.
 * Shown to admins and sales (the panel decides); RLS decides which rows load.
 */

/** What a new proposal starts from, read off a CRM record. */
export function proposalSourceFor(record: WorkspaceRecord): NewProposalSource {
  const src = (record.kind === 'lead' ? record.lead : record.customer) as
    | { lat?: number | null; lng?: number | null; is_commercial?: boolean | null; business_name?: string | null }
    | null;
  return {
    leadId: record.kind === 'lead' ? record.id : (record.lead?.id ?? null),
    customerId: record.kind === 'customer' ? record.id : null,
    jobId: record.currentJob?.id ?? null,
    name: record.name,
    address: record.address,
    lat: src?.lat ?? null,
    lng: src?.lng ?? null,
    email: record.email,
    phone: record.phone,
    isCommercial: src?.is_commercial ?? null,
    businessName: src?.business_name ?? null,
  };
}

/** Create a proposal for the record and return its id (or an error message). */
export async function startProposalForRecord(record: WorkspaceRecord): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  return createProposal(proposalSourceFor(record));
}

const STATUS_TONE: Record<ProposalListItem['status'], { bg: string; fg: string }> = {
  draft: { bg: colors.slateSoft, fg: colors.slateDeep },
  sent: { bg: colors.skySoft, fg: colors.ocean },
  accepted: { bg: colors.oliveSoft, fg: colors.olive },
  declined: { bg: colors.dangerSoft, fg: colors.danger },
};

export function StatusTag({ status }: { status: ProposalListItem['status'] }) {
  const t = STATUS_TONE[status];
  return (
    <View style={[styles.tag, { backgroundColor: t.bg }]}>
      <Text style={[styles.tagText, { color: t.fg }]}>{STATUS_LABEL[status]}</Text>
    </View>
  );
}

export function RecordSolarProposals({ record, Section }: { record: WorkspaceRecord; Section: (p: { title: string; right?: React.ReactNode; children: React.ReactNode }) => React.ReactElement }) {
  const router = useRouter();
  const [rows, setRows] = useState<ProposalListItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchProposals(record.kind === 'lead' ? { leadId: record.id } : { customerId: record.id, leadId: record.lead?.id });
    setRows(res.ok ? res.rows : []);
  }, [record.id, record.kind, record.lead?.id]);

  useEffect(() => {
    setRows(null);
    setError(null);
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    setError(null);
    const res = await startProposalForRecord(record);
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    router.push({ pathname: '/solar/[id]', params: { id: res.id } } as never);
  };

  return (
    <Section
      title={`Solar proposals${rows?.length ? ` · ${rows.length}` : ''}`}
      right={
        <Pressable onPress={() => void create()} disabled={busy} hitSlop={6} accessibilityLabel="New solar proposal">
          {busy ? <ActivityIndicator size="small" color={hubColors.crm.fg} /> : <Ionicons name="add-circle-outline" size={18} color={hubColors.crm.fg} />}
        </Pressable>
      }>
      {rows === null ? <ActivityIndicator size="small" color={hubColors.crm.fg} /> : null}
      {rows?.length === 0 ? (
        <Pressable onPress={() => void create()} disabled={busy} style={({ pressed }) => [styles.empty, pressed && styles.pressed]}>
          <Ionicons name="sunny-outline" size={16} color={colors.amber} />
          <Text style={styles.emptyText}>Design and price a system for {record.name}</Text>
        </Pressable>
      ) : null}
      {rows?.map((r) => (
        <Pressable
          key={r.id}
          onPress={() => router.push({ pathname: '/solar/[id]', params: { id: r.id } } as never)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <View style={styles.body}>
            <Text style={styles.title} numberOfLines={1}>
              {r.proposal_number} · {r.kw_dc ? `${r.kw_dc.toFixed(1)} kW` : 'no design yet'}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {r.price != null ? formatMoney(r.price) : 'not priced'} · {r.title}
            </Text>
          </View>
          <StatusTag status={r.status} />
        </Pressable>
      ))}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs },
  body: { flex: 1, gap: 1 },
  title: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  meta: { color: colors.inkSoft, fontSize: 11, fontWeight: '600' },
  tag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radii.pill },
  tagText: { fontSize: 11, fontWeight: '800' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingVertical: spacing.xs },
  emptyText: { color: hubColors.crm.fg, fontSize: 13, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
