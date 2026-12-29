import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { FieldSelect } from '@/components/crm/workspace/FieldSelect';
import { PanelSection } from '@/components/crm/workspace/PanelSection';
import { TagPills } from '@/components/crm/workspace/TagPills';
import { colors, crmBrand, radii, spacing } from '@/constants/theme';
import {
  createCrmTag,
  setRecordTag,
  TAG_MAX,
  tagsOf,
  TYPE_CUSTOMER,
  typeBlocked,
  type CrmTag,
  type TagKind,
} from '@/lib/crmTags';
import { type WorkspaceRecord } from '@/lib/crmWorkspace';

/**
 * The record's two tags, at the top of the right column (2026-12-28). Each is
 * a drop-down of the tags in use, with a box to type into: it narrows the
 * list, and anything that is not on it yet can be added on the spot — it goes
 * on this record and into the list for everyone.
 */
export function RecordTags({
  record,
  tags,
  canEdit,
  canCreate,
  onChanged,
  onTagCreated,
  onMakeCustomer,
}: {
  record: WorkspaceRecord;
  tags: CrmTag[];
  /** May change this record's tags. */
  canEdit: boolean;
  /** May add a tag to the list (owners, operators, the sales manager). */
  canCreate: boolean;
  onChanged: () => void;
  onTagCreated: (tag: CrmTag) => void;
  /** A lead this user may convert: picking Customer opens the convert box. */
  onMakeCustomer?: () => void;
}) {
  const [open, setOpen] = useState<TagKind | null>(null);
  const [busy, setBusy] = useState<TagKind | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const current = tagsOf(record);

  useEffect(() => {
    setOpen(null);
    setText('');
    setError(null);
  }, [record.key]);

  const toggle = (kind: TagKind) => {
    setText('');
    setError(null);
    setOpen((o) => (o === kind ? null : kind));
  };

  const apply = async (kind: TagKind, label: string | null) => {
    setBusy(kind);
    setError(null);
    const result = await setRecordTag(record, kind, label);
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setOpen(null);
    setText('');
    onChanged();
  };

  const converts = (kind: TagKind, label: string) =>
    kind === 'type' && record.kind === 'lead' && onMakeCustomer !== undefined && label.toLowerCase() === TYPE_CUSTOMER.toLowerCase();

  const choose = (kind: TagKind, label: string) => {
    if (!converts(kind, label)) {
      void apply(kind, label);
      return;
    }
    setOpen(null);
    setText('');
    onMakeCustomer?.();
  };

  const add = async (kind: TagKind) => {
    setBusy(kind);
    setError(null);
    const created = await createCrmTag(kind, text);
    if (!created.ok) {
      setBusy(null);
      setError(created.message);
      return;
    }
    onTagCreated({ kind, label: created.label });
    await apply(kind, created.label);
  };

  if (!canEdit) {
    return (
      <PanelSection title="Tags">
        {current.type || current.service ? <TagPills {...current} /> : <Text style={styles.none}>No tags.</Text>}
      </PanelSection>
    );
  }

  const picker = (kind: TagKind, title: string) => {
    const value = current[kind];
    const q = text.trim().toLowerCase();
    const all = tags.filter((t) => t.kind === kind).map((t) => t.label);
    // A tag the list no longer has still shows on the records that carry it.
    if (value && !all.some((l) => l.toLowerCase() === value.toLowerCase())) all.push(value);
    const shown = q ? all.filter((l) => l.toLowerCase().includes(q)) : all;
    const exact = all.find((l) => l.toLowerCase() === q);
    const canAdd = canCreate && q !== '' && !exact;
    const enter = () => {
      if (exact && (converts(kind, exact) || !(kind === 'type' && typeBlocked(record, exact)))) choose(kind, exact);
      else if (canAdd) void add(kind);
    };
    return (
      <FieldSelect
        label={title}
        value={value ?? ''}
        display={value ?? undefined}
        open={open === kind}
        onToggle={() => toggle(kind)}
        busy={busy === kind}>
        <TextInput
          value={open === kind ? text : ''}
          onChangeText={setText}
          onSubmitEditing={enter}
          placeholder={canCreate ? 'Type to find or create a tag' : 'Type to find a tag'}
          placeholderTextColor={colors.textMuted}
          maxLength={TAG_MAX}
          autoCorrect={false}
          returnKeyType="done"
          accessibilityLabel={`${title} tag: find or create`}
          style={styles.input}
        />
        {canAdd ? (
          <Pressable
            onPress={() => void add(kind)}
            accessibilityRole="button"
            style={({ pressed }) => [styles.create, pressed && styles.pressed]}>
            <Ionicons name="add-circle" size={17} color={crmBrand.fg} />
            <Text style={styles.createText} numberOfLines={2}>
              Create “{text.trim()}”
            </Text>
          </Pressable>
        ) : null}
        {shown.map((label) => {
          const convert = converts(kind, label);
          const blocked = kind === 'type' && !convert ? typeBlocked(record, label) : null;
          const selected = value?.toLowerCase() === label.toLowerCase();
          return (
            <Pressable
              key={label}
              onPress={() => choose(kind, label)}
              disabled={blocked !== null || selected}
              accessibilityRole="menuitem"
              accessibilityState={{ selected, disabled: blocked !== null }}
              style={({ pressed }) => [styles.option, pressed && styles.pressed]}>
              <Text style={[styles.optionText, blocked !== null && styles.blocked]} numberOfLines={1}>
                {label}
              </Text>
              {blocked ? <Text style={styles.hint}>{blocked}</Text> : null}
              {convert ? <Ionicons name="arrow-forward" size={15} color={crmBrand.fg} /> : null}
              {selected ? <Ionicons name="checkmark" size={15} color={crmBrand.fg} /> : null}
            </Pressable>
          );
        })}
        {!q && value ? (
          <Pressable
            onPress={() => void apply(kind, null)}
            accessibilityRole="menuitem"
            style={({ pressed }) => [styles.option, styles.clear, pressed && styles.pressed]}>
            <Text style={[styles.optionText, styles.none]}>No tag</Text>
          </Pressable>
        ) : null}
      </FieldSelect>
    );
  };

  return (
    <PanelSection title="Tags" right={busy ? <ActivityIndicator size="small" color={crmBrand.fg} /> : null}>
      <TagPills {...current} />
      {picker('type', 'Type')}
      {picker('service', 'Service')}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </PanelSection>
  );
}

const styles = StyleSheet.create({
  input: {
    margin: spacing.xs + 2,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm,
    borderRadius: radii.sm - 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  create: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm + 1,
    backgroundColor: crmBrand.bg,
  },
  createText: { flex: 1, color: crmBrand.deep, fontSize: 13, fontWeight: '800' },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.sm + 1,
  },
  optionText: { flex: 1, color: colors.ink, fontSize: 13, fontWeight: '600' },
  blocked: { color: colors.textMuted, fontWeight: '500' },
  hint: { color: colors.textMuted, fontSize: 11, fontWeight: '600' },
  clear: { borderTopWidth: 1, borderTopColor: colors.line },
  none: { color: colors.inkSoft, fontSize: 13, fontWeight: '500' },
  error: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  pressed: { opacity: 0.6 },
});
