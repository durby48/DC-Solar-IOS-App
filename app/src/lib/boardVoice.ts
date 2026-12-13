/**
 * Boardroom voices (2026-12-13): each agent speaks in its own free, built-in
 * voice — iPhone voices in the app (expo-speech), the browser's
 * speechSynthesis voices on app.dcsolarkc.com. No paid text-to-speech.
 *
 * A seat's `voice_name` (board_agents) wins when this device has a voice by
 * that name. Otherwise seats are dealt DIFFERENT voices from the device's
 * English list in seat order, so six agents do not all sound alike; each
 * seat's pitch (0.9–1.1) separates them further where the device has only a
 * voice or two. Rate is the seat's rate × Devon's Jarvis speed setting.
 *
 * Twilio owns the audio during a call: nothing speaks while one is live.
 */

import type { BoardAgent } from '@/lib/board';
import { getAssistantState } from '@/lib/assistantSession';
import { getCallSession, isLive } from '@/lib/callSession';
import { listVoices, speak, stopSpeaking, type VoiceOption } from '@/lib/speech';

let voices: VoiceOption[] | null = null;
let loading: Promise<VoiceOption[]> | null = null;

export async function boardVoices(): Promise<VoiceOption[]> {
  if (voices) return voices;
  if (!loading) {
    loading = listVoices()
      .then((v) => {
        voices = v;
        return v;
      })
      .catch(() => {
        voices = [];
        return [];
      });
  }
  return loading;
}

/** Voice ids by agent key, distinct where the device has enough voices. */
export async function assignVoices(agents: BoardAgent[]): Promise<Record<string, string | null>> {
  const all = await boardVoices();
  const out: Record<string, string | null> = {};
  const used = new Set<string>();
  // Prefer US then GB voices for the automatic deal, best quality first (listVoices order).
  const pool = [
    ...all.filter((v) => /en[-_]us/i.test(v.language)),
    ...all.filter((v) => /en[-_]gb/i.test(v.language)),
    ...all.filter((v) => !/en[-_](us|gb)/i.test(v.language)),
  ].filter((v) => !/novelty|whisper|bells|bubbles|cellos|zarvox|trinoids|boing|jester|organ|superstar|bad news|good news|albert|wobble/i.test(v.name));
  for (const a of agents) {
    const want = a.voice_name?.trim().toLowerCase();
    const named = want ? all.find((v) => v.name.toLowerCase() === want) ?? all.find((v) => v.name.toLowerCase().includes(want)) : undefined;
    if (named) {
      out[a.key] = named.id;
      used.add(named.id);
    }
  }
  let i = 0;
  for (const a of agents) {
    if (out[a.key] !== undefined) continue;
    const free = pool.find((v) => !used.has(v.id));
    const pick = free ?? pool[i % Math.max(pool.length, 1)];
    out[a.key] = pick?.id ?? null;
    if (pick) used.add(pick.id);
    i++;
  }
  return out;
}

/** Speak as one agent. Returns false when nothing could speak (no voice support, or a call is live). */
export function speakAs(
  agent: Pick<BoardAgent, 'voice_rate' | 'voice_pitch'>,
  voiceId: string | null,
  text: string,
  onDone: () => void,
): boolean {
  if (isLive(getCallSession())) return false;
  const base = getAssistantState().settings.rate || 1;
  return speak(text, {
    voice: voiceId,
    rate: Math.min(2, Math.max(0.5, (agent.voice_rate || 1) * base)),
    pitch: Math.min(2, Math.max(0.5, agent.voice_pitch || 1)),
    onDone,
  });
}

export function stopBoardVoice(): void {
  stopSpeaking();
}
