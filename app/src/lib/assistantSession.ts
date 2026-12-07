import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';

import {
  fetchThreadMessages,
  sendToAssistant,
  type AssistantAction,
  type AssistantContext,
  type AssistantMessage,
} from '@/lib/assistant';
import { getCallSession, isLive, useCallSession } from '@/lib/callSession';
import {
  abortListening,
  bestDefaultVoice,
  speak,
  speechInputSupported,
  startListening,
  stopListening,
  stopSpeaking,
} from '@/lib/speech';

/**
 * The live assistant conversation, owned by the app rather than a screen
 * (build 43, 2026-12-07) — so the floating mic on any screen and the full
 * /assistant screen share one conversation, one microphone and one voice.
 *
 * Flow: hold the mic → `beginListening` (on-device speech-to-text, live
 * transcript) → let go → `finishListening` (the recognizer delivers its final
 * text, then it is sent) → `thinking` → the reply is spoken (`speaking`) →
 * `idle`. `stopAll` silences everything at once.
 *
 * Twilio owns the audio during a call: `useAssistantCallGuard` (mounted by the
 * FAB layer) stops listening and speaking the moment a call goes live, and
 * nothing starts while one is live.
 */

export type AssistantPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface AssistantSettings {
  /** A voice identifier; null = the best en-US voice on the device. */
  voice: string | null;
  rate: number;
  speakReplies: boolean;
}

export interface AssistantState {
  phase: AssistantPhase;
  transcript: string;
  error: string | null;
  notConfigured: boolean;
  threadId: string | null;
  messages: AssistantMessage[];
  /** What the person has open (a customer, lead or job), set by screens / the FAB. */
  context: AssistantContext | null;
  settings: AssistantSettings;
  /** The reply that just arrived — the FAB shows it as a bubble for a moment. */
  lastReply: { text: string; at: number } | null;
}

const SETTINGS_KEY = 'assistant.settings';
const DEFAULT_SETTINGS: AssistantSettings = { voice: null, rate: 1, speakReplies: true };

let state: AssistantState = {
  phase: 'idle',
  transcript: '',
  error: null,
  notConfigured: false,
  threadId: null,
  messages: [],
  context: null,
  settings: DEFAULT_SETTINGS,
  lastReply: null,
};
const listeners = new Set<() => void>();
/** Bumped by every new request / new thread so a late reply never lands in the wrong place. */
let generation = 0;
let sendWhenEnded = false;
let endTimer: ReturnType<typeof setTimeout> | null = null;
let defaultVoice: string | null | undefined;
let settingsLoaded = false;

function set(next: Partial<AssistantState>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getAssistantState(): AssistantState {
  return state;
}

export function useAssistant(): AssistantState {
  return useSyncExternalStore(subscribe, getAssistantState, getAssistantState);
}

// ---------------------------------------------------------------- settings

export async function loadAssistantSettings(): Promise<void> {
  if (settingsLoaded) return;
  settingsLoaded = true;
  try {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AssistantSettings>;
      set({
        settings: {
          voice: typeof p.voice === 'string' ? p.voice : null,
          rate: typeof p.rate === 'number' && p.rate >= 0.5 && p.rate <= 2 ? p.rate : 1,
          speakReplies: p.speakReplies !== false,
        },
      });
    }
  } catch {
    // defaults
  }
}

export function updateAssistantSettings(patch: Partial<AssistantSettings>): void {
  const settings = { ...state.settings, ...patch };
  set({ settings });
  AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)).catch(() => {});
}

async function voiceToUse(): Promise<string | null> {
  if (state.settings.voice) return state.settings.voice;
  if (defaultVoice === undefined) defaultVoice = (await bestDefaultVoice())?.id ?? null;
  return defaultVoice;
}

// ---------------------------------------------------------------- context

export function setAssistantContext(context: AssistantContext | null): void {
  const a = state.context;
  if (a?.route === context?.route && a?.customerId === context?.customerId && a?.leadId === context?.leadId && a?.jobId === context?.jobId) return;
  set({ context });
}

/**
 * A screen that knows exactly which record is open (e.g. the CRM workspace's
 * selected customer) can say so while it is mounted; it wins over the route.
 */
let screenContext: AssistantContext | null = null;
export function useAssistantScreenContext(context: AssistantContext | null): void {
  // Opt out of React Compiler: the effect writes module state (see useHideKeypadButton).
  'use no memo';
  const key = context ? `${context.customerId ?? ''}|${context.leadId ?? ''}|${context.jobId ?? ''}` : '';
  useEffect(() => {
    if (!key) return;
    const [customerId, leadId, jobId] = key.split('|');
    const mine: AssistantContext = { customerId: customerId || null, leadId: leadId || null, jobId: jobId || null };
    screenContext = mine;
    return () => {
      if (screenContext === mine) screenContext = null;
    };
  }, [key]);
}

function currentContext(): AssistantContext | null {
  if (!screenContext) return state.context;
  return { ...(state.context ?? {}), ...screenContext };
}

// ---------------------------------------------------------------- speaking

export async function speakText(text: string): Promise<void> {
  if (isLive(getCallSession())) return;
  const voice = await voiceToUse();
  const started = speak(text, {
    voice,
    rate: state.settings.rate,
    onStart: () => set({ phase: 'speaking' }),
    onDone: () => {
      if (state.phase === 'speaking') set({ phase: 'idle' });
    },
  });
  if (started) set({ phase: 'speaking' });
}

export function stopTalking(): void {
  stopSpeaking();
  if (state.phase === 'speaking') set({ phase: 'idle' });
}

// ---------------------------------------------------------------- listening

export function voiceInputAvailable(): boolean {
  return speechInputSupported();
}

export async function beginListening(): Promise<void> {
  if (isLive(getCallSession())) {
    set({ error: 'Not while a call is on — the call has the microphone.' });
    return;
  }
  if (state.phase === 'listening') return;
  stopSpeaking();
  sendWhenEnded = false;
  set({ phase: 'listening', transcript: '', error: null });
  const ok = await startListening({
    onTranscript: (text) => set({ transcript: text }),
    onError: (message) => set({ error: message }),
    onEnd: () => {
      if (endTimer) clearTimeout(endTimer);
      endTimer = null;
      const shouldSend = sendWhenEnded;
      sendWhenEnded = false;
      if (state.phase === 'listening') set({ phase: 'idle' });
      if (shouldSend) void sendHeard();
    },
  });
  if (!ok && getAssistantState().phase === 'listening') set({ phase: 'idle' });
}

/** Released the mic: wait for the final words, then send them. */
export function finishListening(): void {
  if (state.phase !== 'listening') return;
  sendWhenEnded = true;
  stopListening();
  // If the recognizer never reports its end, send what we have anyway.
  if (endTimer) clearTimeout(endTimer);
  endTimer = setTimeout(() => {
    endTimer = null;
    if (!sendWhenEnded) return;
    sendWhenEnded = false;
    abortListening();
    if (state.phase === 'listening') set({ phase: 'idle' });
    void sendHeard();
  }, 2500);
}

function sendHeard() {
  const text = state.transcript.trim();
  if (!text) {
    set({ error: state.error ?? "I didn't catch that. Hold the mic and speak." });
    return;
  }
  return sendText(text);
}

// ---------------------------------------------------------------- talking to the server

export async function sendText(text: string): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  stopSpeaking();
  const gen = ++generation;
  const optimistic: AssistantMessage = {
    id: `local-${Date.now()}`,
    role: 'user',
    content: clean,
    drafts: [],
    actions: [],
    created_at: new Date().toISOString(),
  };
  set({ phase: 'thinking', error: null, transcript: '', notConfigured: false, messages: [...state.messages, optimistic] });
  const res = await sendToAssistant({ text: clean, threadId: state.threadId, context: currentContext() });
  if (gen !== generation) return;
  if (!res.ok) {
    set({ phase: 'idle', error: res.message, notConfigured: res.notConfigured === true });
    return;
  }
  const reply: AssistantMessage = {
    id: res.messageId || `reply-${Date.now()}`,
    role: 'assistant',
    content: res.reply,
    drafts: res.drafts,
    actions: res.actions,
    created_at: new Date().toISOString(),
  };
  set({ phase: 'idle', threadId: res.threadId, messages: [...state.messages, reply], lastReply: { text: res.reply, at: Date.now() } });
  if (state.settings.speakReplies && res.reply) await speakText(res.reply);
}

/** Silence everything: the microphone, the voice, and any reply still on its way stays quiet. */
export function stopAll(): void {
  sendWhenEnded = false;
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  abortListening();
  stopSpeaking();
  if (state.phase === 'thinking') generation++;
  if (state.phase !== 'idle') set({ phase: 'idle' });
}

export function newConversation(): void {
  stopAll();
  generation++;
  set({ threadId: null, messages: [], error: null, transcript: '', lastReply: null });
}

export async function openConversation(threadId: string): Promise<void> {
  stopAll();
  const gen = ++generation;
  set({ threadId, messages: [], error: null });
  const messages = await fetchThreadMessages(threadId);
  if (gen === generation) set({ messages });
}

export function clearAssistantError(): void {
  if (state.error) set({ error: null, notConfigured: false });
}

export function patchAction(id: string, patch: Partial<AssistantAction>): void {
  set({
    messages: state.messages.map((m) =>
      m.actions.some((a) => a.id === id) ? { ...m, actions: m.actions.map((a) => (a.id === id ? { ...a, ...patch } : a)) } : m,
    ),
  });
}

/** Stops listening and speaking the moment a phone call goes live (Twilio owns the audio). */
export function useAssistantCallGuard(): boolean {
  'use no memo';
  const session = useCallSession();
  const live = isLive(session);
  useEffect(() => {
    if (live) stopAll();
  }, [live]);
  return live;
}
