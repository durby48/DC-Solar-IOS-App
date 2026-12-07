import Ionicons from '@expo/vector-icons/Ionicons';
import * as Clipboard from 'expo-clipboard';
import { Stack, router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button, Card } from '@/components/ui';
import { colors, radii, spacing } from '@/constants/theme';
import { useAdminOnlyScreen } from '@/lib/adminGate';
import {
  ACTION_ICON,
  ACTION_LABEL,
  assistantStatus,
  deleteThread,
  dismissAction,
  executeAction,
  fetchAssistantThreads,
  type AssistantAction,
  type AssistantDraft,
  type AssistantMessage,
  type AssistantThread,
} from '@/lib/assistant';
import {
  beginListening,
  clearAssistantError,
  finishListening,
  getAssistantState,
  loadAssistantSettings,
  newConversation,
  openConversation,
  patchAction,
  sendText,
  speakText,
  stopAll,
  updateAssistantSettings,
  useAssistant,
  useAssistantCallGuard,
  voiceInputAvailable,
} from '@/lib/assistantSession';
import { tapLight, tapMedium } from '@/lib/haptics';
import { listVoices, type VoiceOption } from '@/lib/speech';

/**
 * The assistant ("Jarvis", build 43, 2026-12-07) — admins only.
 *
 * Hold the big mic to talk, let go to send; the reply is read aloud. Drafts
 * (blog, newsletter, social, website copy) arrive as cards to copy or share.
 * Anything that would change the business — a text, task, note, appointment,
 * job day or estimate — arrives as a CONFIRMATION CARD and only happens when
 * you press Confirm (lib/assistant.ts `executeAction`, your own permissions).
 * The text box works everywhere, including the web and older app builds.
 */

const RATES = [0.85, 1, 1.1, 1.25];
const NOT_SET_UP =
  'The assistant is not set up yet: an Anthropic API key has to be added as the ANTHROPIC_API_KEY edge-function secret in Supabase.';

export default function AssistantScreen() {
  const gate = useAdminOnlyScreen();
  const a = useAssistant();
  const live = useAssistantCallGuard();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [panel, setPanel] = useState<'none' | 'settings' | 'history'>('none');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const scroller = useRef<ScrollView>(null);
  const canListen = voiceInputAvailable();

  useEffect(() => {
    void loadAssistantSettings();
  }, []);

  useEffect(() => {
    if (!gate.isAdmin) return;
    let alive = true;
    void assistantStatus().then((s) => {
      if (alive) setConfigured(s ? s.configured : null);
    });
    return () => {
      alive = false;
    };
  }, [gate.isAdmin]);

  // Leaving the screen stops the microphone (speech may finish).
  useEffect(() => () => {
    if (getAssistantState().phase === 'listening') stopAll();
  }, []);

  const send = () => {
    const t = text.trim();
    if (!t || a.phase === 'thinking') return;
    setText('');
    tapLight();
    void sendText(t);
  };

  if (gate.phase === 'loading' || gate.blocked) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: 'Assistant' }} />
        <ActivityIndicator color={colors.accentPrimary} />
      </View>
    );
  }

  const notSetUp = configured === false || a.notConfigured;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <Stack.Screen
        options={{
          title: 'Assistant',
          headerRight: () => (
            <View style={styles.headerButtons}>
              <HeaderIcon icon="time-outline" label="Past conversations" onPress={() => setPanel(panel === 'history' ? 'none' : 'history')} />
              <HeaderIcon icon="options-outline" label="Voice settings" onPress={() => setPanel(panel === 'settings' ? 'none' : 'settings')} />
              <HeaderIcon icon="create-outline" label="New conversation" onPress={() => { newConversation(); setPanel('none'); }} />
            </View>
          ),
        }}
      />

      <ScrollView
        ref={scroller}
        style={styles.flex}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}>
        {notSetUp ? (
          <Card style={styles.banner}>
            <AppText variant="bodyStrong">Not set up yet</AppText>
            <AppText variant="caption" color={colors.textSecondary}>
              {NOT_SET_UP}
            </AppText>
          </Card>
        ) : null}
        {live ? (
          <Card style={styles.banner}>
            <AppText variant="caption">A call is on — voice is paused until it ends. You can still type.</AppText>
          </Card>
        ) : null}

        {panel === 'settings' ? <SettingsPanel /> : null}
        {panel === 'history' ? <HistoryPanel onOpen={() => setPanel('none')} /> : null}

        {a.messages.length === 0 && panel === 'none' ? (
          <View style={styles.empty}>
            <Ionicons name="sparkles" size={36} color={colors.accentPrimary} />
            <AppText variant="heading" align="center">
              {canListen ? 'Hold the mic and ask' : 'Ask me anything about the business'}
            </AppText>
            <AppText variant="caption" color={colors.textSecondary} align="center">
              “What’s on the schedule tomorrow?” · “Who still owes us money?” · “Text the Smiths that we’re running 20 minutes late.” ·
              “Draft a newsletter about hail season.” · “Make an estimate for 24 panels R&R on DC-26063.”
            </AppText>
          </View>
        ) : null}

        {a.messages.map((m) => (
          <MessageView key={m.id} message={m} />
        ))}

        {a.phase === 'listening' ? (
          <View style={[styles.bubble, styles.userBubble, styles.liveBubble]}>
            <AppText color={colors.textInverse}>{a.transcript || 'Listening…'}</AppText>
          </View>
        ) : null}
        {a.phase === 'thinking' ? (
          <View style={styles.thinking}>
            <ActivityIndicator color={colors.accentPrimary} />
            <AppText variant="caption" color={colors.textSecondary}>
              Thinking…
            </AppText>
          </View>
        ) : null}
        {a.error && !a.notConfigured ? (
          <Pressable onPress={clearAssistantError}>
            <Card style={styles.errorCard}>
              <AppText variant="caption" color={colors.danger}>
                {a.error}
              </AppText>
            </Card>
          </Pressable>
        ) : null}
      </ScrollView>

      <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
        <View style={styles.controls}>
          {a.phase === 'speaking' || a.phase === 'thinking' ? (
            <Button label="Stop" icon="stop" variant="secondary" size="sm" onPress={stopAll} />
          ) : (
            <View style={styles.controlSpacer} />
          )}
          {canListen ? (
            <BigMic disabled={live || a.phase === 'thinking'} listening={a.phase === 'listening'} speaking={a.phase === 'speaking'} />
          ) : null}
          <View style={styles.controlSpacer} />
        </View>
        <View style={styles.inputRow}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={canListen ? 'Or type…' : 'Type a question or a request…'}
            placeholderTextColor={colors.textMuted}
            style={styles.input}
            multiline
            onSubmitEditing={Platform.OS === 'web' ? send : undefined}
            blurOnSubmit={Platform.OS === 'web'}
            onKeyPress={(e) => {
              const ne = e.nativeEvent as { key?: string; shiftKey?: boolean };
              if (Platform.OS === 'web' && ne.key === 'Enter' && !ne.shiftKey) {
                (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                send();
              }
            }}
          />
          <Pressable
            onPress={send}
            disabled={!text.trim() || a.phase === 'thinking'}
            accessibilityRole="button"
            accessibilityLabel="Send"
            style={({ pressed }) => [styles.sendButton, (!text.trim() || a.phase === 'thinking') && styles.disabled, pressed && styles.pressed]}>
            <Ionicons name="arrow-up" size={20} color={colors.textOnAction} />
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

function HeaderIcon({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} style={styles.headerIcon}>
      <Ionicons name={icon} size={22} color={colors.textPrimary} />
    </Pressable>
  );
}

function BigMic({ disabled, listening, speaking }: { disabled: boolean; listening: boolean; speaking: boolean }) {
  return (
    <Pressable
      disabled={disabled}
      onPressIn={() => {
        if (speaking) return;
        tapMedium();
        clearAssistantError();
        void beginListening();
      }}
      onPressOut={() => {
        if (speaking) {
          stopAll();
          return;
        }
        tapLight();
        finishListening();
      }}
      accessibilityRole="button"
      accessibilityLabel="Hold to talk"
      style={({ pressed }) => [
        styles.bigMic,
        listening && styles.bigMicLive,
        disabled && styles.disabled,
        pressed && !listening && styles.pressed,
      ]}>
      <Ionicons name={listening ? 'mic' : 'mic-outline'} size={38} color={listening ? '#fff' : colors.textOnAction} />
      <AppText variant="caption" color={listening ? '#fff' : colors.textOnAction} style={styles.bigMicLabel}>
        {listening ? 'Let go to send' : 'Hold to talk'}
      </AppText>
    </Pressable>
  );
}

function MessageView({ message }: { message: AssistantMessage }) {
  const mine = message.role === 'user';
  return (
    <View style={styles.messageBlock}>
      {message.content ? (
        <Pressable
          onLongPress={() => {
            if (!mine) void speakText(message.content);
          }}
          style={[styles.bubble, mine ? styles.userBubble : styles.botBubble]}>
          <AppText color={mine ? colors.textInverse : colors.textPrimary}>{message.content}</AppText>
        </Pressable>
      ) : null}
      {message.drafts.map((d, i) => (
        <DraftCard key={`${message.id}-d${i}`} draft={d} />
      ))}
      {message.actions.map((act) => (
        <ActionCard key={act.id} action={act} />
      ))}
    </View>
  );
}

const DRAFT_LABEL: Record<string, string> = {
  blog_post: 'Blog post',
  newsletter: 'Newsletter',
  social_post: 'Social post',
  website_copy: 'Website copy',
  email: 'Email',
  other: 'Draft',
};

function DraftCard({ draft }: { draft: AssistantDraft }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const full = `${draft.title}\n\n${draft.body}`;
  return (
    <Card style={styles.card}>
      <View style={styles.cardHead}>
        <Ionicons name="document-text-outline" size={18} color={colors.accentPrimary} />
        <AppText variant="section" color={colors.textSecondary}>
          {DRAFT_LABEL[draft.kind] ?? 'Draft'}
        </AppText>
      </View>
      <AppText variant="bodyStrong">{draft.title}</AppText>
      <AppText numberOfLines={open ? undefined : 8} selectable>
        {draft.body}
      </AppText>
      <View style={styles.cardButtons}>
        <Button label={open ? 'Less' : 'Show all'} variant="ghost" size="sm" onPress={() => setOpen(!open)} />
        <Button
          label={copied ? 'Copied' : 'Copy'}
          icon="copy-outline"
          variant="secondary"
          size="sm"
          onPress={() => {
            void Clipboard.setStringAsync(full).then(() => setCopied(true));
          }}
        />
        {Platform.OS !== 'web' ? (
          <Button label="Share" icon="share-outline" variant="secondary" size="sm" onPress={() => void Share.share({ message: full })} />
        ) : null}
      </View>
    </Card>
  );
}

function ActionCard({ action }: { action: AssistantAction }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = action.status;
  const result = (action.result ?? {}) as Record<string, unknown>;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    tapMedium();
    const r = await executeAction(action);
    setBusy(false);
    if (r.ok) patchAction(action.id, { status: 'done', result: r.result });
    else {
      setError(r.message);
      patchAction(action.id, { status: 'failed', result: { error: r.message } });
    }
  };

  return (
    <Card style={[styles.card, styles.actionCard]}>
      <View style={styles.cardHead}>
        <Ionicons name={ACTION_ICON[action.kind] as keyof typeof Ionicons.glyphMap} size={18} color={colors.accentPrimary} />
        <AppText variant="section" color={colors.textSecondary}>
          {status === 'proposed' ? 'Needs your OK' : status === 'done' ? 'Done' : status === 'dismissed' ? 'Dismissed' : 'Did not work'}
        </AppText>
      </View>
      <AppText>{action.summary}</AppText>
      {error || (status === 'failed' && typeof result.error === 'string') ? (
        <AppText variant="caption" color={colors.danger}>
          {error ?? String(result.error)}
        </AppText>
      ) : null}
      {status === 'proposed' || status === 'failed' ? (
        <View style={styles.cardButtons}>
          <Button
            label="Dismiss"
            variant="ghost"
            size="sm"
            disabled={busy}
            onPress={() => {
              patchAction(action.id, { status: 'dismissed' });
              void dismissAction(action);
            }}
          />
          <Button
            label={status === 'failed' ? 'Try again' : ACTION_LABEL[action.kind]}
            icon="checkmark"
            size="sm"
            loading={busy}
            onPress={() => void confirm()}
          />
        </View>
      ) : null}
      {status === 'done' && action.kind === 'create_estimate_draft' && typeof result.entryId === 'string' ? (
        <View style={styles.cardButtons}>
          <Button
            label="Open in document builder"
            icon="open-outline"
            variant="secondary"
            size="sm"
            onPress={() =>
              router.push({ pathname: '/document-builder', params: { jobId: String(result.jobId ?? ''), entryId: result.entryId as string } } as never)
            }
          />
        </View>
      ) : null}
      {status === 'done' && action.kind === 'schedule_job_day' && typeof result.jobId === 'string' ? (
        <View style={styles.cardButtons}>
          <Button label="Open job" icon="open-outline" variant="secondary" size="sm" onPress={() => router.push(`/job/${result.jobId as string}` as never)} />
        </View>
      ) : null}
    </Card>
  );
}

function SettingsPanel() {
  const a = useAssistant();
  const [voices, setVoices] = useState<VoiceOption[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    let alive = true;
    void listVoices().then((v) => {
      if (alive) setVoices(v);
    });
    return () => {
      alive = false;
    };
  }, []);
  const shown = voices ? (showAll ? voices : voices.slice(0, 8)) : [];
  return (
    <Card style={styles.card}>
      <AppText variant="heading">Voice</AppText>
      <View style={styles.settingRow}>
        <AppText style={styles.flex}>Read replies aloud</AppText>
        <Switch value={a.settings.speakReplies} onValueChange={(v) => updateAssistantSettings({ speakReplies: v })} />
      </View>
      <AppText variant="section" color={colors.textSecondary}>
        Speed
      </AppText>
      <View style={styles.chips}>
        {RATES.map((r) => (
          <Chip key={r} label={r === 1 ? 'Normal' : `${r}×`} on={Math.abs(a.settings.rate - r) < 0.01} onPress={() => updateAssistantSettings({ rate: r })} />
        ))}
      </View>
      <AppText variant="section" color={colors.textSecondary}>
        Voice
      </AppText>
      {voices === null ? <ActivityIndicator color={colors.accentPrimary} /> : null}
      {voices && voices.length === 0 ? (
        <AppText variant="caption" color={colors.textSecondary}>
          No voices on this device or app build.
        </AppText>
      ) : null}
      <Chip label="Best available (automatic)" on={a.settings.voice === null} onPress={() => updateAssistantSettings({ voice: null })} />
      {shown.map((v) => (
        <Pressable
          key={v.id}
          onPress={() => {
            updateAssistantSettings({ voice: v.id });
            void speakText('Good evening. Jarvis, at your service.');
          }}
          style={[styles.voiceRow, a.settings.voice === v.id && styles.voiceRowOn]}>
          <AppText style={styles.flex}>{v.name}</AppText>
          <AppText variant="caption" color={colors.textSecondary}>
            {v.language}
            {v.quality !== 'Default' ? ` · ${v.quality}` : ''}
          </AppText>
        </Pressable>
      ))}
      {voices && voices.length > 8 ? (
        <Button label={showAll ? 'Fewer voices' : `All ${voices.length} English voices`} variant="ghost" size="sm" onPress={() => setShowAll(!showAll)} />
      ) : null}
      {Platform.OS === 'ios' ? (
        <AppText variant="caption" color={colors.textSecondary}>
          For a more natural voice, download an Enhanced or Premium voice in iPhone Settings → Accessibility → Spoken Content → Voices → English, then pick it here.
        </AppText>
      ) : null}
    </Card>
  );
}

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, on && styles.chipOn]} accessibilityRole="button" accessibilityState={{ selected: on }}>
      <AppText variant="caption" color={on ? colors.textOnAction : colors.textPrimary}>
        {label}
      </AppText>
    </Pressable>
  );
}

function HistoryPanel({ onOpen }: { onOpen: () => void }) {
  const [threads, setThreads] = useState<AssistantThread[] | null>(null);
  const load = useCallback(() => {
    void fetchAssistantThreads().then(setThreads);
  }, []);
  useEffect(load, [load]);
  return (
    <Card style={styles.card}>
      <AppText variant="heading">Past conversations</AppText>
      {threads === null ? <ActivityIndicator color={colors.accentPrimary} /> : null}
      {threads && threads.length === 0 ? (
        <AppText variant="caption" color={colors.textSecondary}>
          Nothing yet.
        </AppText>
      ) : null}
      {(threads ?? []).map((t) => (
        <View key={t.id} style={styles.threadRow}>
          <Pressable
            style={styles.flex}
            onPress={() => {
              void openConversation(t.id);
              onOpen();
            }}>
            <AppText numberOfLines={1}>{t.title || 'Conversation'}</AppText>
            <AppText variant="caption" color={colors.textSecondary}>
              {new Date(t.updated_at).toLocaleString()}
            </AppText>
          </Pressable>
          <Pressable
            accessibilityLabel="Delete conversation"
            hitSlop={8}
            onPress={() => {
              void deleteThread(t.id).then(load);
            }}>
            <Ionicons name="trash-outline" size={18} color={colors.textMuted} />
          </Pressable>
        </View>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceAlt },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceAlt },
  headerButtons: { flexDirection: 'row', gap: 14, paddingRight: Platform.OS === 'web' ? 12 : 0 },
  headerIcon: { padding: 2 },
  list: { padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.lg, maxWidth: 820, width: '100%', alignSelf: 'center' },
  banner: { gap: 4 },
  empty: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xl, paddingHorizontal: spacing.md },
  messageBlock: { gap: spacing.sm },
  bubble: { maxWidth: '88%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: colors.surfaceInverse, borderBottomRightRadius: 6 },
  liveBubble: { opacity: 0.75 },
  botBubble: { alignSelf: 'flex-start', backgroundColor: colors.surface, borderBottomLeftRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs },
  errorCard: { borderColor: colors.danger, borderWidth: 1 },
  card: { gap: spacing.sm },
  actionCard: { borderColor: colors.accentPrimary, borderWidth: 1 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardButtons: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: spacing.sm },
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  controlSpacer: { width: 80 },
  bigMic: {
    width: 104,
    height: 104,
    borderRadius: 52,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sun,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  bigMicLive: { backgroundColor: colors.danger, transform: [{ scale: 1.08 }] },
  bigMicLabel: { marginTop: 2, fontSize: 11 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, maxWidth: 820, width: '100%', alignSelf: 'center' },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    color: colors.textPrimary,
    fontSize: 16,
  },
  sendButton: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.sun },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  settingRow: { flexDirection: 'row', alignItems: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.border, alignSelf: 'flex-start' },
  chipOn: { backgroundColor: colors.sun, borderColor: colors.sun },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 8, paddingHorizontal: 10, borderRadius: radii.sm },
  voiceRowOn: { backgroundColor: colors.surfaceSunk },
  threadRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 6 },
});

// A render error replaces only this screen; the header / tab bar stay.
export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
