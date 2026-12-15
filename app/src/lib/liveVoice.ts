/**
 * Live voice in the Boardroom (2026-12-15): talk with a board seat in its
 * ElevenLabs voice, as a real back-and-forth conversation.
 *
 * Each seat is an ElevenLabs agent (Claude as its LLM) that reads and writes
 * the same board_memory, briefings and CRM as the seat on this screen — see
 * docs/VOICE_AGENTS.md. The `voice-token` edge function hands out a
 * short-lived conversation token for one seat; the ElevenLabs key never
 * reaches the phone.
 *
 * Web (app.dcsolarkc.com) runs the session in the page with @elevenlabs/client.
 * The phone opens /voice-call on app.dcsolarkc.com inside a WebView (iOS
 * WKWebView gives it the mic), so the native app needs no second WebRTC stack
 * next to Twilio's. See components/board/LiveTalk(.native).tsx.
 */

import { readFunctionError } from '@/lib/artwork';
import { supabase } from '@/lib/supabase';

export const VOICE_CALL_URL = 'https://app.dcsolarkc.com/voice-call';

/** The front-door agent that can hand Devon to any seat. Not a board_agents row. */
export const CHIEF_OF_STAFF = { key: 'chief', display_name: 'Chief of Staff', role: 'Chief of Staff' } as const;

export type VoiceTokenResult =
  | { ok: true; token: string; agentId: string }
  | { ok: false; message: string; notConfigured?: boolean };

export async function fetchVoiceToken(agentKey: string): Promise<VoiceTokenResult> {
  try {
    const { data, error } = await supabase.functions.invoke('voice-token', { body: { agent: agentKey } });
    if (error) {
      const message = (await readFunctionError(error)) ?? 'Could not start the call. Check the connection and try again.';
      return { ok: false, message, notConfigured: /not switched on|not_configured/i.test(message) };
    }
    const d = data as { ok?: boolean; token?: string; agentId?: string; error?: string };
    if (!d?.ok || !d.token || !d.agentId) return { ok: false, message: d?.error ?? 'Could not start the call.' };
    return { ok: true, token: d.token, agentId: d.agentId };
  } catch {
    return { ok: false, message: 'Could not start the call. Check the connection and try again.' };
  }
}

/** Link the phone's WebView opens. Everything rides in the #hash, so it never reaches a server log. */
export function voiceCallUrl(input: { token: string; agentKey: string; name: string }): string {
  const h = new URLSearchParams({ t: input.token, k: input.agentKey, n: input.name, embed: '1' });
  return `${VOICE_CALL_URL}#${h.toString()}`;
}

export type LiveLine = { role: 'user' | 'agent'; text: string };
export type LiveStatus = 'starting' | 'connected' | 'ended' | 'error';
