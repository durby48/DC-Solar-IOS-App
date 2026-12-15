import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { StatusTag } from '@/components/solar/RecordSolarProposals';
import { AppText, Card, Screen } from '@/components/ui';
import { colors, hubColors, radii, spacing } from '@/constants/theme';
import { useRoleGate } from '@/lib/role';
import { formatMoney } from '@/lib/solar/finance';
import { createProposal, fetchProposals, STATUS_LABEL, type ProposalListItem } from '@/lib/solar/proposals';
import { PROPOSAL_STATUSES, type ProposalStatus } from '@/lib/solar/types';

/**
 * `/solar` — Solar proposals (2026-12-14). Every proposal the caller may see
 * (RLS: admins and the sales manager all, a rep their own), newest first,
 * with its status, size, price and who it is for. "New proposal" starts a
 * blank one; proposals for a lead or customer usually start from the CRM
 * record (Solar action / Solar proposals section), which links and prefills.
 */
export default function SolarProposalsScreen() {
  const router = useRouter();
  const { phase, role } = useRoleGate();
  const allowed = role?.isAdmin === true || role?.isSales === true;
  const [rows, setRows] = useState<ProposalListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState<ProposalStatus | 'all'>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    const res = await fetchProposals();
    if (res.ok) {
      setRows(res.rows);
      setError(null);
    } else {
      setRows([]);
      setError(res.message);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (phase === 'ready' && allowed) void load();
    }, [phase, allowed, load]),
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (rows ?? []).filter(
      (r) =>
        (status === 'all' || r.status === status) &&
        (!q || [r.proposal_number, r.title, r.customer_name, r.address].some((v) => v.toLowerCase().includes(q))),
    );
  }, [rows, status, query]);

  const create = async () => {
    setCreating(true);
    const res = await createProposal({});
    setCreating(false);
    if (res.ok) router.push({ pathname: '/solar/[id]', params: { id: res.id } } as never);
    else setError(res.message);
  };

  if (phase === 'loading') {
    return (
      <Screen edges={[]}>
        <Stack.Screen options={{ title: 'Solar proposals' }} />
        <ActivityIndicator color={hubColors.crm.fg} style={styles.loading} />
      </Screen>
    );
  }
  if (!allowed) {
    return (
      <Screen edges={[]}>
        <Stack.Screen options={{ title: 'Solar proposals' }} />
        <AppText variant="body" color={colors.textSecondary}>
          Solar proposals are for administrators and sales.
        </AppText>
      </Screen>
    );
  }

  return (
    <Screen edges={[]} contentContainerStyle={styles.content} onRefresh={() => void load()}>
      <Stack.Screen options={{ title: 'Solar proposals' }} />
      <View style={styles.head}>
        <AppText variant="caption" color={colors.textSecondary} style={styles.flex}>
          Design and price commercial and residential systems. Start from a lead or customer in the CRM to link and prefill it.
        </AppText>
        <Pressable
          onPress={() => void create()}
          disabled={creating}
          accessibilityRole="button"
          style={({ pressed }) => [styles.newButton, (pressed || creating) && styles.pressed]}>
          {creating ? <ActivityIndicator size="small" color={colors.textOnAction} /> : <Ionicons name="add" size={18} color={colors.textOnAction} />}
          <Text style={styles.newText}>New proposal</Text>
        </Pressable>
      </View>

      <View style={styles.filters}>
        {(['all', ...PROPOSAL_STATUSES] as const).map((s) => (
          <Pressable key={s} onPress={() => setStatus(s)} style={[styles.chip, status === s && styles.chipOn]}>
            <Text style={[styles.chipText, status === s && styles.chipTextOn]}>{s === 'all' ? 'All' : STATUS_LABEL[s]}</Text>
          </Pressable>
        ))}
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search"
          placeholderTextColor={colors.textMuted}
          style={styles.search}
        />
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {rows === null ? (
        <ActivityIndicator color={hubColors.crm.fg} style={styles.loading} />
      ) : shown.length === 0 ? (
        <AppText variant="body" color={colors.textSecondary}>
          {rows.length ? 'Nothing matches.' : 'No proposals yet.'}
        </AppText>
      ) : (
        <Card padded={false}>
          {shown.map((r, i) => (
            <Pressable
              key={r.id}
              onPress={() => router.push({ pathname: '/solar/[id]', params: { id: r.id } } as never)}
              style={({ pressed }) => [styles.row, i > 0 && styles.rowBorder, pressed && styles.pressed]}>
              <View style={styles.icon}>
                <Ionicons name="sunny" size={18} color={colors.amber} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.title} numberOfLines={1}>
                  {r.proposal_number} · {r.customer_name || r.title || 'Untitled'}
                </Text>
                <Text style={styles.sub} numberOfLines={1}>
                  {r.address || 'No address yet'}
                </Text>
                <Text style={styles.counts}>
                  {r.kw_dc ? `${r.kw_dc.toFixed(1)} kW DC` : 'No design yet'}
                  {r.price != null ? ` · ${formatMoney(r.price)}` : ''}
                  {r.lead_id ? ' · lead' : r.customer_id ? ' · customer' : ''}
                </Text>
              </View>
              <StatusTag status={r.status} />
            </Pressable>
          ))}
        </Card>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: spacing.md, paddingBottom: spacing.xxl },
  loading: { marginTop: spacing.xl },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  newButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.sun,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radii.pill,
    minHeight: 40,
  },
  newText: { color: colors.textOnAction, fontWeight: '800', fontSize: 14 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.olive, borderColor: colors.olive },
  chipText: { color: colors.ink, fontSize: 13, fontWeight: '700' },
  chipTextOn: { color: colors.textInverse },
  search: {
    flexGrow: 1,
    minWidth: 140,
    backgroundColor: colors.surface,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 12,
    paddingVertical: 6,
    color: colors.ink,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  icon: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.amberSoft, alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  sub: { color: colors.textSecondary, fontSize: 12, fontWeight: '600' },
  counts: { color: colors.textMuted, fontSize: 12, fontWeight: '600', marginTop: 2 },
  error: { color: colors.danger, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
