import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { AppText, Button, Chip } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { fetchBoard, MEMORY_KINDS, replyAsMemory, replyAsTask, type BoardAgent, type MemoryKind } from '@/lib/board';
import { success, warn } from '@/lib/haptics';

/**
 * "Tell the board" (2026-12-13) — the confirm sheet behind the floating admin
 * mic (components/assistant/AssistantMic). What Devon said lands here,
 * editable; he picks who it is for (the whole board, or one agent) and
 * either SAVES IT AS A MEMORY (board_memory, read by every morning's
 * homework) or MAKES A TASK (lib/tasks.ts). Nothing happens without a tap.
 */
export function TellBoardSheet({
  visible,
  initialText,
  onClose,
}: {
  visible: boolean;
  initialText: string;
  onClose: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [agents, setAgents] = useState<BoardAgent[]>([]);
  const [scope, setScope] = useState('board');
  const [kind, setKind] = useState<MemoryKind>('preference');
  const [busy, setBusy] = useState<'memory' | 'task' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!visible) return;
    setText(initialText);
    setMessage(null);
    setBusy(null);
  }, [visible, initialText]);

  useEffect(() => {
    if (!visible || agents.length) return;
    let alive = true;
    void fetchBoard().then((r) => {
      if (alive && r.status === 'ok') setAgents(r.agents);
    });
    return () => {
      alive = false;
    };
  }, [visible, agents.length]);

  const scopeName = scope === 'board' ? 'the whole board' : agents.find((a) => a.key === scope)?.display_name ?? scope;

  const run = async (what: 'memory' | 'task') => {
    if (!text.trim() || busy) return;
    setBusy(what);
    setMessage(null);
    const r =
      what === 'memory'
        ? await replyAsMemory({ agentKey: scope, text, kind, source: 'manual' })
        : await replyAsTask({ agentKey: scope, agentName: scopeName, text });
    setBusy(null);
    if (r.ok) {
      success();
      setMessage({ ok: true, text: what === 'memory' ? `Saved — ${scopeName} will remember it.` : 'Task added to your list.' });
      setTimeout(onClose, 900);
    } else {
      warn();
      setMessage({ ok: false, text: r.message });
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={styles.flex} onPress={onClose} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.titleRow}>
              <AppText variant="heading" style={styles.flex}>
                Tell the board
              </AppText>
              <Button
                label="Boardroom"
                icon="people"
                variant="ghost"
                size="sm"
                onPress={() => {
                  onClose();
                  router.push('/boardroom' as never);
                }}
              />
            </View>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="What should the board know or do?"
              placeholderTextColor={colors.textMuted}
              style={styles.input}
              multiline
              autoFocus={!initialText}
              accessibilityLabel="What to tell the board"
            />
            <AppText variant="section" color={colors.textSecondary}>
              For
            </AppText>
            <View style={styles.chips}>
              <Chip label="Whole board" selected={scope === 'board'} tone="olive" onPress={() => setScope('board')} />
              {agents.map((a) => (
                <Chip key={a.key} label={a.display_name} selected={scope === a.key} tone="olive" onPress={() => setScope(a.key)} />
              ))}
            </View>
            <AppText variant="section" color={colors.textSecondary}>
              Kind of memory
            </AppText>
            <View style={styles.chips}>
              {MEMORY_KINDS.map((k) => (
                <Chip key={k.kind} label={k.label} selected={kind === k.kind} onPress={() => setKind(k.kind)} />
              ))}
            </View>
            {message ? (
              <AppText variant="caption" color={message.ok ? colors.success : colors.danger}>
                {message.text}
              </AppText>
            ) : null}
            <Button label="Save as board memory" icon="bookmark" fullWidth size="lg" disabled={!text.trim()} loading={busy === 'memory'} onPress={() => void run('memory')} />
            <Button label="Make it a task" icon="checkbox" variant="secondary" fullWidth disabled={!text.trim()} loading={busy === 'task'} onPress={() => void run('task')} />
            <Button label="Cancel" variant="ghost" onPress={onClose} />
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
    maxHeight: '88%',
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  body: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xl },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  input: {
    minHeight: 96,
    maxHeight: 200,
    padding: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: 17,
    textAlignVertical: 'top',
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
