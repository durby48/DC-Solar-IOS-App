import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';

import type { AssistantContext } from '@/lib/assistant';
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
 * Jarvis's microphone, voice and draft, owned by the app rather than a screen
 * (build 43, 2026-12-07) — so the floating mic on any screen and the full
 * /assistant screen share one microphone, one voice and one draft.
 *
 * NO SERVER (2026-12-07 rework): Jarvis no longer calls the `assistant` edge
 * function / Anthropic API. Flow: hold the mic → `beginListening` (on-device
 * speech-to-text, live transcript) → let go → `finishListening` (the
 * recognizer delivers its final words) → they become the `draft` → the
 * /assistant screen hands the draft to the Claude app (lib/claudeHandoff.ts).
 * Speech out is only short local confirmations ("Sending to Claude").
 *
 * Twilio owns the audio during a call: `useAssistantCallGuard` (mounted by the
 * FAB layer) stops listening and speaking the moment a call goes live, and
 * nothing starts while one is live.
 */

export type AssistantPhase = 'idle' | 'listening' | 'speaking';

export interface AssistantSettings {
  /** A voice identifier; null = the best en-US voice on the device. */
  voice: string | null;
  rate: number;
  /** Speak the short confirmations ("Sending to Claude"). Key kept from the API era. */
  speakReplies: boolean;
}

export interface AssistantState {
  phase: AssistantPhase;
  transcript: string;
  error: string | null;
  /** What Devon will hand to Claude — the heard words, editable in the text box. */
  draft: string;
  /** What the person has open (a customer, lead or job), set by screens / the FAB. */
  context: AssistantContext | null;
  settings: AssistantSettings;
}

const SETTINGS_KEY = 'assistant.settings';
const DEFAULT_SETTINGS: AssistantSettings = { voice: null, rate: 1, speakReplies: true };

let state: AssistantState = {
  phase: 'idle',
  transcript: '',
  error: null,
  draft: '',
  context: null,
  settings: DEFAULT_SETTINGS,
};
const listeners = new Set<() => void>();
let sendWhenEnded = false;
/** Called once with the final words of a hold-to-talk (the FAB opens the screen). */
let onHeardOnce: ((text: string) => void) | null = null;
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
  // The Jarvis screen itself is not a record: keep what was open before it.
  if (context?.route === '/assistant') return;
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

export function currentContext(): AssistantContext | null {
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

/** A short local confirmation — only if spoken confirmations are on and no call is live. */
export function speakConfirmation(text: string): void {
  if (!state.settings.speakReplies) return;
  void speakText(text);
}

export function stopTalking(): void {
  stopSpeaking();
  if (state.phase === 'speaking') set({ phase: 'idle' });
}

// ---------------------------------------------------------------- listening

export function voiceInputAvailable(): boolean {
  return speechInputSupported();
}

export async function beginListening(onHeard?: (text: string) => void): Promise<void> {
  if (isLive(getCallSession())) {
    set({ error: 'Not while a call is on — the call has the microphone.' });
    return;
  }
  if (state.phase === 'listening') return;
  stopSpeaking();
  sendWhenEnded = false;
  onHeardOnce = onHeard ?? null;
  set({ phase: 'listening', transcript: '', error: null });
  const ok = await startListening({
    onTranscript: (text) => set({ transcript: text }),
    onError: (message) => set({ error: message }),
    onEnd: () => {
      if (endTimer) clearTimeout(endTimer);
      endTimer = null;
      const shouldKeep = sendWhenEnded;
      sendWhenEnded = false;
      if (state.phase === 'listening') set({ phase: 'idle' });
      if (shouldKeep) keepHeard();
    },
  });
  if (!ok && getAssistantState().phase === 'listening') set({ phase: 'idle' });
}

/** Released the mic: wait for the final words, then put them in the draft. */
export function finishListening(): void {
  if (state.phase !== 'listening') return;
  sendWhenEnded = true;
  stopListening();
  // If the recognizer never reports its end, keep what we have anyway.
  if (endTimer) clearTimeout(endTimer);
  endTimer = setTimeout(() => {
    endTimer = null;
    if (!sendWhenEnded) return;
    sendWhenEnded = false;
    abortListening();
    if (state.phase === 'listening') set({ phase: 'idle' });
    keepHeard();
  }, 2500);
}

function keepHeard() {
  const text = state.transcript.trim();
  const cb = onHeardOnce;
  onHeardOnce = null;
  if (!text) {
    set({ error: state.error ?? "I didn't catch that. Hold the mic and speak." });
    return;
  }
  set({ draft: text, transcript: '' });
  cb?.(text);
}

// ---------------------------------------------------------------- the draft

export function setDraft(draft: string): void {
  if (draft !== state.draft) set({ draft });
}

/** Silence everything: the microphone and the voice. */
export function stopAll(): void {
  sendWhenEnded = false;
  onHeardOnce = null;
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  abortListening();
  stopSpeaking();
  if (state.phase !== 'idle') set({ phase: 'idle' });
}

export function clearAssistantError(): void {
  if (state.error) set({ error: null });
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
