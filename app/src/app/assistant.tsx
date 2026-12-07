import Ionicons from '@expo/vector-icons/Ionicons';
import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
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
  beginListening,
  clearAssistantError,
  currentContext,
  finishListening,
  getAssistantState,
  loadAssistantSettings,
  setDraft,
  speakConfirmation,
  speakText,
  stopAll,
  updateAssistantSettings,
  useAssistant,
  useAssistantCallGuard,
  voiceInputAvailable,
} from '@/lib/assistantSession';
import { askClaude, contextNote, sendToClaudeCode, withContext } from '@/lib/claudeHandoff';
import { tapLight, tapMedium } from '@/lib/haptics';
import { listVoices, type VoiceOption } from '@/lib/speech';

/**
 * Jarvis (build 43; reworked 2026-12-07) — admins only. NO Anthropic API and
 * no server call: Jarvis captures what Devon says and hands it to the Claude
 * app (lib/claudeHandoff.ts).
 *
 * Hold the big mic (or the floating one) to talk; the words land in the text
 * box (editable; on the web the box is the only input). Then:
 *   • Ask Claude → copies the text, opens the Claude app (claude://, fallback
 *     claude.ai/new); paste and send — the DC Solar connector has the data.
 *   • Send to Claude Code → opens claude://code/new prefilled, on this app's
 *     repo, for app changes and builds.
 * The open record (customer / lead / job route) is added when there is one.
 * The old chat / confirmation-card flow (lib/assistant.ts, `assistant` edge
 * function) is no longer reached from here.
 */

const RATES = [0.85, 1, 1.1, 1.25];
const QUICK_PROMPTS = [
  "What's on the schedule this week?",
  'Who owes us money?',
  "Draft this week's newsletter",
  'Write a blog post about solar remove & reinstall before a re-roof',
];
const CHAT_HINT = "Copied. Paste and send — the DC Solar connector has your data. For voice, tap Claude's voice button.";
const CODE_HINT = 'Opened a new Claude Code session on the DC Solar app repo. Check the text and send it.';

export default function AssistantScreen() {
  const gate = useAdminOnlyScreen();
  const a = useAssistant();
  const live = useAssistantCallGuard();
  const insets = useSafeAreaInsets();
  const [showSettings, setShowSettings] = useState(false);
  const [includeRecord, setIncludeRecord] = useState(true);
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState<'chat' | 'code' | null>(null);
  const canListen = voiceInputAvailable();

  useEffect(() => {
    void loadAssistantSettings();
  }, []);

  // Leaving the screen stops the microphone (speech may finish).
  useEffect(() => () => {
    if (getAssistantState().phase === 'listening') stopAll();
  }, []);

  if (gate.phase === 'loading' || gate.blocked) {
    return (
      <View style={styles.center}>
        <Stack.Screen options={{ title: 'Jarvis' }} />
        <ActivityIndicator color={colors.accentPrimary} />
      </View>
    );
  }

  const context = currentContext();
  const note = contextNote(context);
  const text = a.draft.trim();
  const fullText = () => withContext(text, includeRecord ? context : null);

  // Native: speak first, open a moment later so the words are heard. Web: open
  // inside the tap (a delayed window.open is blocked as a popup).
  const handOff = (kind: 'chat' | 'code') => {
    if (!text || busy) return;
    setBusy(kind);
    tapMedium();
    const go = () => {
      const run = kind === 'chat' ? askClaude(fullText()) : sendToClaudeCode(fullText());
      void run
        .then((r) => setHint(kind === 'chat' ? (r.copied ? CHAT_HINT : CHAT_HINT.replace('Copied. ', 'Copy failed — select the text above. ')) : CODE_HINT))
        .catch(() => setHint('Could not open Claude. The text is in the box above — copy it by hand.'))
        .finally(() => setBusy(null));
    };
    if (Platform.OS === 'web' || live || !a.settings.speakReplies) {
      go();
      return;
    }
    speakConfirmation(kind === 'chat' ? 'Sending to Claude. Paste and send.' : 'Sending to Claude Code.');
    setTimeout(go, kind === 'chat' ? 1400 : 900);
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <Stack.Screen
        options={{
          title: 'Jarvis',
          headerRight: () => (
            <View style={styles.headerButtons}>
              <HeaderIcon icon="options-outline" label="Voice settings" onPress={() => setShowSettings(!showSettings)} />
            </View>
          ),
        }}
      />

      <ScrollView style={styles.flex} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        {live ? (
          <Card style={styles.banner}>
            <AppText variant="caption">A call is on — voice is paused until it ends. You can still type.</AppText>
          </Card>
        ) : null}

        {showSettings ? <SettingsPanel /> : null}

        <View style={styles.intro}>
          <Ionicons name="sparkles" size={30} color={colors.accentPrimary} />
          <AppText variant="heading" align="center">
            {canListen ? 'Hold the mic and talk' : 'Type what you need'}
          </AppText>
          <AppText variant="caption" color={colors.textSecondary} align="center">
            Jarvis hands it to Claude — the Claude app has your DC Solar data through the connector.
          </AppText>
        </View>

        <TextInput
          value={a.phase === 'listening' ? a.transcript : a.draft}
          onChangeText={(t) => {
            setDraft(t);
            if (hint) setHint(null);
          }}
          editable={a.phase !== 'listening'}
          placeholder={a.phase === 'listening' ? 'Listening…' : canListen ? 'What you say shows here — or type' : 'Type a question or a request…'}
          placeholderTextColor={colors.textMuted}
          style={[styles.input, a.phase === 'listening' && styles.inputLive]}
          multiline
          accessibilityLabel="Request for Claude"
        />

        {note ? (
          <Pressable
            onPress={() => setIncludeRecord(!includeRecord)}
            accessibilityRole="switch"
            accessibilityState={{ checked: includeRecord }}
            style={styles.recordRow}>
            <Ionicons name={includeRecord ? 'checkbox' : 'square-outline'} size={20} color={colors.accentPrimary} />
            <AppText variant="caption" color={colors.textSecondary} style={styles.flex} numberOfLines={2}>
              Include {note}
            </AppText>
          </Pressable>
        ) : null}

        {a.error ? (
          <Pressable onPress={clearAssistantError}>
            <Card style={styles.errorCard}>
              <AppText variant="caption" color={colors.danger}>
                {a.error}
              </AppText>
            </Card>
          </Pressable>
        ) : null}

        <View style={styles.chips}>
          {QUICK_PROMPTS.map((q) => (
            <Chip
              key={q}
              label={q}
              on={a.draft === q}
              onPress={() => {
                tapLight();
                setDraft(q);
                setHint(null);
              }}
            />
          ))}
        </View>

        <Button
          label="Ask Claude"
          icon="chatbubbles"
          size="lg"
          fullWidth
          disabled={!text || a.phase === 'listening'}
          loading={busy === 'chat'}
          onPress={() => handOff('chat')}
        />
        <Button
          label="Send to Claude Code (this app's project)"
          icon="code-slash"
          variant="secondary"
          size="lg"
          fullWidth
          disabled={!text || a.phase === 'listening'}
          loading={busy === 'code'}
          onPress={() => handOff('code')}
        />

        {hint ? (
          <Card style={styles.hintCard}>
            <AppText variant="caption">{hint}</AppText>
          </Card>
        ) : null}

        {a.draft ? (
          <Button
            label="Clear"
            icon="close"
            variant="ghost"
            size="sm"
            onPress={() => {
              setDraft('');
              setHint(null);
            }}
          />
        ) : null}
      </ScrollView>

      {canListen ? (
        <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, spacing.sm) }]}>
          <BigMic disabled={live} listening={a.phase === 'listening'} speaking={a.phase === 'speaking'} />
        </View>
      ) : null}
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
        {listening ? 'Let go when done' : 'Hold to talk'}
      </AppText>
    </Pressable>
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
        <AppText style={styles.flex}>Spoken confirmations</AppText>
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

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surfaceAlt },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceAlt },
  headerButtons: { flexDirection: 'row', gap: 14, paddingRight: Platform.OS === 'web' ? 12 : 0 },
  headerIcon: { padding: 2 },
  list: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl, maxWidth: 820, width: '100%', alignSelf: 'center' },
  banner: { gap: 4 },
  intro: { alignItems: 'center', gap: spacing.xs, paddingTop: spacing.sm, paddingHorizontal: spacing.md },
  input: {
    minHeight: 120,
    maxHeight: 260,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    color: colors.textPrimary,
    fontSize: 17,
    textAlignVertical: 'top',
  },
  inputLive: { borderColor: colors.danger, borderWidth: 2 },
  recordRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 36 },
  errorCard: { borderColor: colors.danger, borderWidth: 1 },
  hintCard: { borderColor: colors.accentPrimary, borderWidth: 1 },
  card: { gap: spacing.sm },
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    alignItems: 'center',
  },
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
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  settingRow: { flexDirection: 'row', alignItems: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radii.pill, borderWidth: 1, borderColor: colors.border, alignSelf: 'flex-start' },
  chipOn: { backgroundColor: colors.sun, borderColor: colors.sun },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 8, paddingHorizontal: 10, borderRadius: radii.sm },
  voiceRowOn: { backgroundColor: colors.surfaceSunk },
});

// A render error replaces only this screen; the header / tab bar stay.
export { ScreenErrorBoundary as ErrorBoundary } from '@/components/ScreenErrorBoundary';
