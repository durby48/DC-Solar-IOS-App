import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { EditorSheet } from '@/components/contacts/EditorSheet';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import { formatPhone } from '@/lib/comms';
import { convertLeadToCustomer, fetchCrmCustomers, isReferralContact } from '@/lib/crm';
import { matchCustomers, searchCustomers } from '@/lib/customerMatch';
import { type Customer } from '@/lib/types';

/**
 * Lead → customer, in one box everywhere (2026-12-29, Devon): picking Customer
 * in the Type tag, setting a lead to Won, the Lead section's button, Estimate
 * on a lead, the lead's page and the customer list all open this.
 *
 * It looks for them among the customers first. The same person coming back
 * used to be a dead end: names are unique, so converting them just failed.
 */

export interface ConvertibleLeadLite {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
}

export interface Converted {
  customerId: string;
  jobId: string | null;
}

interface BoxProps {
  lead: ConvertibleLeadLite;
  /** Estimate needs a project to hang off, so there is no choice to make. */
  projectRequired?: boolean;
  onDone: (result: Converted) => void;
  /** Converted, with a warning still on screen. */
  onPartly?: (result: Converted) => void;
}

export function ConvertLeadBox({ lead, projectRequired = false, onDone, onPartly }: BoxProps) {
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState(false);
  /** The customer id being linked, or 'new'. */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Converted, but something is worth reading before moving on. */
  const [partly, setPartly] = useState<{ result: Converted; warning: string } | null>(null);

  useEffect(() => {
    let live = true;
    setFailed(false);
    void fetchCrmCustomers().then((r) => {
      if (!live) return;
      if (r.status === 'ok') setCustomers(r.customers);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  const matches = useMemo(() => (customers ? matchCustomers(lead, customers) : []), [customers, lead]);
  const found = useMemo(() => (customers ? searchCustomers(query, customers) : []), [customers, query]);

  const run = async (customerId: string | null) => {
    if (busy) return;
    // Names are unique in the database; say what to do about it.
    if (customerId === null && customers?.some((c) => c.name.toLowerCase() === lead.name.toLowerCase())) {
      setError(`There is already a customer named ${lead.name}. Use them above, or change this lead's name first.`);
      return;
    }
    setBusy(customerId ?? 'new');
    setError(null);
    const result = await convertLeadToCustomer(lead.id, { createJob: projectRequired || project, customerId });
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const done = { customerId: result.customerId, jobId: result.jobId };
    if (result.warning) {
      setPartly({ result: done, warning: result.warning });
      onPartly?.(done);
    } else {
      onDone(done);
    }
  };

  if (partly) {
    return (
      <View style={styles.box}>
        <Text style={styles.body}>{partly.warning}</Text>
        <Pressable
          onPress={() => onDone(partly.result)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.primary, pressed && styles.pressed]}>
          <Text style={styles.primaryText}>Open the customer</Text>
        </Pressable>
      </View>
    );
  }

  if (failed) {
    return (
      <View style={styles.box}>
        <Text style={styles.body}>Could not load the customer list to check for a match.</Text>
        <Pressable
          onPress={() => setAttempt((n) => n + 1)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}>
          <Text style={styles.secondaryText}>Try again</Text>
        </Pressable>
      </View>
    );
  }

  if (!customers) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={crmBrand.fg} />
        <Text style={styles.muted}>Checking for a match</Text>
      </View>
    );
  }

  const row = (c: Customer, reason: string | null) => (
    <Pressable
      key={c.id}
      onPress={() => void run(c.id)}
      disabled={busy !== null}
      accessibilityRole="button"
      accessibilityLabel={`Use ${c.name}`}
      style={({ pressed }) => [styles.match, reason !== null && styles.matchOn, (pressed || busy !== null) && styles.pressed]}>
      <View style={styles.flexOne}>
        <Text style={styles.name} numberOfLines={1}>
          {c.name}
        </Text>
        {reason ? <Text style={styles.reason}>{reason}</Text> : null}
        <Text style={styles.muted} numberOfLines={2}>
          {[isReferralContact(c) ? 'Referral network' : null, c.phone_e164 ? formatPhone(c.phone_e164) : c.phone, c.address]
            .filter(Boolean)
            .join(' · ') || 'No phone or address on file'}
        </Text>
      </View>
      <View style={styles.use}>
        {busy === c.id ? (
          <ActivityIndicator size="small" color={colors.textOnAction} />
        ) : (
          <Text style={styles.primaryText}>Use this one</Text>
        )}
      </View>
    </Pressable>
  );

  const shownIds = new Set(matches.map((m) => m.customer.id));
  const others = found.filter((c) => !shownIds.has(c.id));

  return (
    <View style={styles.box}>
      {matches.length > 0 ? (
        <>
          <Text style={styles.heading}>{matches.length === 1 ? 'Already a customer?' : 'Already one of these customers?'}</Text>
          {matches.map((m) => row(m.customer, m.reason))}
        </>
      ) : (
        <Text style={styles.body}>No customer matches this phone, email, name or address.</Text>
      )}

      <View style={styles.search}>
        <Ionicons name="search" size={15} color={colors.inkSoft} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Find another customer"
          placeholderTextColor={colors.textMuted}
          autoCorrect={false}
          accessibilityLabel="Find another customer"
          style={styles.input}
        />
      </View>
      {others.map((c) => row(c, null))}
      {query.trim() && found.length === 0 ? <Text style={styles.muted}>No customer matches “{query.trim()}”.</Text> : null}

      {projectRequired ? (
        <Text style={styles.muted}>A new project is opened for the estimate.</Text>
      ) : (
        <View style={styles.toggle}>
          <Text style={[styles.body, styles.flexOne]}>Also start a project</Text>
          <Switch
            value={project}
            onValueChange={setProject}
            disabled={busy !== null}
            accessibilityLabel="Also start a project"
            trackColor={{ true: colors.olive, false: colors.borderStrong }}
          />
        </View>
      )}

      <Pressable
        onPress={() => void run(null)}
        disabled={busy !== null}
        accessibilityRole="button"
        style={({ pressed }) => [
          matches.length > 0 ? styles.secondary : styles.primary,
          (pressed || busy !== null) && styles.pressed,
        ]}>
        {busy === 'new' ? (
          <ActivityIndicator size="small" color={matches.length > 0 ? crmBrand.fg : colors.textOnAction} />
        ) : (
          <Text style={matches.length > 0 ? styles.secondaryText : styles.primaryText}>Create a new customer</Text>
        )}
      </Pressable>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Text style={styles.muted}>The lead is marked Won. Its texts, calls, notes and tasks move to the customer.</Text>
    </View>
  );
}

export function ConvertLeadSheet({ visible, onClose, ...box }: BoxProps & { visible: boolean; onClose: () => void }) {
  // Closing on a warning still counts: they ARE a customer by then.
  const partly = useRef<Converted | null>(null);
  const close = () => {
    const done = partly.current;
    partly.current = null;
    if (done) box.onDone(done);
    else onClose();
  };
  return (
    <EditorSheet visible={visible} title={`Make ${box.lead.name} a customer`} onClose={close}>
      {/* Mounted per opening, so it never shows the last lead's matches. */}
      {visible ? (
        <ConvertLeadBox
          key={box.lead.id}
          {...box}
          onDone={(r) => {
            partly.current = null;
            box.onDone(r);
          }}
          onPartly={(r) => {
            partly.current = r;
          }}
        />
      ) : null}
    </EditorSheet>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm + 2 },
  loading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, paddingVertical: spacing.xl },
  flexOne: { flex: 1 },
  heading: { color: crmBrand.fg, fontSize: 13, fontWeight: '800' },
  body: { color: colors.ink, fontSize: 14, fontWeight: '600', lineHeight: 20 },
  muted: { color: colors.textMuted, fontSize: 12, fontWeight: '600', lineHeight: 17 },
  match: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm + 2,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  matchOn: { borderColor: crmBrand.fg, backgroundColor: colors.oliveTint },
  name: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  reason: { color: crmBrand.fg, fontSize: 12, fontWeight: '800' },
  use: {
    minHeight: 36,
    minWidth: 104,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.sun,
    alignItems: 'center',
    justifyContent: 'center',
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  input: { flex: 1, minHeight: 42, color: colors.ink, fontSize: 15, fontWeight: '500' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  primary: { minHeight: 44, borderRadius: radii.pill, backgroundColor: colors.sun, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: colors.textOnAction, fontSize: 13, fontWeight: '800' },
  secondary: {
    minHeight: 44,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: crmBrand.fg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { color: crmBrand.fg, fontSize: 13, fontWeight: '800' },
  error: { color: colors.danger, fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
