import Ionicons from '@expo/vector-icons/Ionicons';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { AgentAvatar } from '@/components/board/BoardParts';
import { AppText, Button, Chip } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import {
  deleteMemory,
  fetchMemory,
  MEMORY_KINDS,
  saveMemory,
  updateMemory,
  type BoardAgent,
  type BoardMemory,
  type MemoryKind,
} from '@/lib/board';
import { success, warn } from '@/lib/haptics';

/**
 * One agent's memory (or the whole board's, agentKey 'board') — what the
 * homework reads every morning before it writes a briefing. Add, edit, delete.
 * (2026-12-13)
 */
export function MemorySheet({ agent, onClose }: { agent: BoardAgent | 'board' | null; onClose: () => void }) {
  const visible = agent !== null;
  const key = agent === 'board' ? 'board' : agent?.key ?? '';
  const name = agent === 'board' ? 'Whole board' : agent?.display_name ?? '';
  const [items, setItems] = useState<BoardMemory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<MemoryKind>('preference');
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!key) return;
    const r = await fetchMemory(key);
    if (r.status === 'ok') setItems(r.memories);
    else setError('Could not load the memory.');
  }, [key]);

  useEffect(() => {
    if (!visible) return;
    setItems(null);
    setError(null);
    setDraft('');
    setEditing(null);
    void load();
  }, [visible, load]);

  const done = (r: { ok: boolean; message?: string }) => {
    setBusy(false);
    if (r.ok) {
      success();
      setError(null);
      void load();
    } else {
      warn();
      setError(r.message ?? 'Something went wrong.');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.flex} onPress={onClose} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.titleRow}>
              {agent && agent !== 'board' ? <AgentAvatar agent={agent} size={36} /> : <Ionicons name="people" size={28} color={colors.accentPrimary} />}
              <View style={styles.flex}>
                <AppText variant="heading">{name} — memory</AppText>
                <AppText variant="caption" color={colors.textSecondary}>
                  Read every morning before the briefing is written.
                </AppText>
              </View>
              <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" hitSlop={8}>
                <Ionicons name="close" size={24} color={colors.textPrimary} />
              </Pressable>
            </View>

            {items === null && !error ? <ActivityIndicator color={colors.accentPrimary} /> : null}
            {items && !items.length ? (
              <AppText variant="caption" color={colors.textSecondary}>
                Nothing yet. Reply in a meeting, hold the floating mic, or add one below.
              </AppText>
            ) : null}
            {items?.map((m) =>
              editing?.id === m.id ? (
                <View key={m.id} style={styles.item}>
                  <TextInput value={editing.body} onChangeText={(t) => setEditing({ id: m.id, body: t })} multiline style={styles.input} autoFocus />
                  <View style={styles.row}>
                    <Button label="Save" size="sm" loading={busy} onPress={() => {
                      setBusy(true);
                      void updateMemory(m.id, { body: editing.body }).then((r) => {
                        if (r.ok) setEditing(null);
                        done(r);
                      });
                    }} />
                    <Button label="Cancel" size="sm" variant="ghost" onPress={() => setEditing(null)} />
                  </View>
                </View>
              ) : (
                <View key={m.id} style={styles.item}>
                  <View style={styles.row}>
                    <Chip label={MEMORY_KINDS.find((k) => k.kind === m.kind)?.label ?? m.kind} />
                    <AppText variant="caption" color={colors.textMuted} style={styles.flex}>
                      {new Date(m.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {m.source === 'meeting' ? 'said in a meeting' : m.source === 'claude' ? 'from Claude' : 'added'}
                    </AppText>
                    <Pressable onPress={() => setEditing({ id: m.id, body: m.body })} accessibilityRole="button" accessibilityLabel="Edit" hitSlop={8} style={styles.icon}>
                      <Ionicons name="create-outline" size={20} color={colors.accentLink} />
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        setBusy(true);
                        void deleteMemory(m.id).then(done);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="Delete"
                      hitSlop={8}
                      style={styles.icon}>
                      <Ionicons name="trash-outline" size={20} color={colors.danger} />
                    </Pressable>
                  </View>
                  <AppText>{m.body}</AppText>
                </View>
              ),
            )}

            {error ? (
              <AppText variant="caption" color={colors.danger}>
                {error}
              </AppText>
            ) : null}

            <AppText variant="section" color={colors.textSecondary}>
              Add a memory
            </AppText>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder={`Something ${name === 'Whole board' ? 'the board' : name} should always keep in mind`}
              placeholderTextColor={colors.textMuted}
              multiline
              style={styles.input}
            />
            <View style={styles.chips}>
              {MEMORY_KINDS.map((k) => (
                <Chip key={k.kind} label={k.label} selected={kind === k.kind} onPress={() => setKind(k.kind)} />
              ))}
            </View>
            <Button
              label="Add"
              icon="add"
              disabled={!draft.trim()}
              loading={busy && !editing}
              onPress={() => {
                setBusy(true);
                void saveMemory({ agentKey: key, body: draft, kind, source: 'manual' }).then((r) => {
                  if (r.ok) setDraft('');
                  done(r);
                });
              }}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: 'rgba(20,24,20,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.surfaceAlt,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    maxHeight: '90%',
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  body: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  item: { gap: 6, padding: spacing.sm + 2, borderRadius: radii.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  icon: { padding: 4 },
  input: {
    minHeight: 72,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: 16,
    textAlignVertical: 'top',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
