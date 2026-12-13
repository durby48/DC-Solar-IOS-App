import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

/**
 * Speech in and out for the assistant (build 43, 2026-12-07) — the phone side.
 * `speech.ts` is the web side; both export the same shape.
 *
 * GUARDED: expo-speech and expo-speech-recognition are native modules that
 * only exist from build 43 (runtime 7). Their packages call
 * `requireNativeModule` the moment they are imported, which THROWS on a binary
 * without them — so nothing here imports them at the top. Each is `require`d
 * lazily, and only after `requireOptionalNativeModule` has seen the native half.
 * On an older binary every function quietly reports "unavailable".
 *
 * Twilio owns the audio session during a call (lib/voice.native.ts): callers
 * stop all of this when a call starts, and the speech synthesizer runs on its
 * own system audio session (`useApplicationAudioSession: false`) so it never
 * reconfigures the app's.
 */

type SpeechModule = typeof import('expo-speech');
type RecognitionModule = typeof import('expo-speech-recognition');

let speechMod: SpeechModule | null | undefined;
let recMod: RecognitionModule | null | undefined;

function speech(): SpeechModule | null {
  if (speechMod !== undefined) return speechMod;
  try {
    speechMod = requireOptionalNativeModule('ExpoSpeech') ? (require('expo-speech') as SpeechModule) : null;
  } catch {
    speechMod = null;
  }
  return speechMod;
}

function recognition(): RecognitionModule | null {
  if (recMod !== undefined) return recMod;
  try {
    recMod = requireOptionalNativeModule('ExpoSpeechRecognition')
      ? (require('expo-speech-recognition') as RecognitionModule)
      : null;
  } catch {
    recMod = null;
  }
  return recMod;
}

export interface VoiceOption {
  id: string;
  name: string;
  /** 'Premium' | 'Enhanced' | 'Default' */
  quality: string;
  language: string;
}

export function speechOutputSupported(): boolean {
  return speech() !== null;
}

export function speechInputSupported(): boolean {
  const r = recognition();
  if (!r) return false;
  try {
    return r.ExpoSpeechRecognitionModule.isRecognitionAvailable();
  } catch {
    return false;
  }
}

const QUALITY_RANK: Record<string, number> = { Premium: 3, Enhanced: 2, Default: 1 };

/** English voices, best first (Premium → Enhanced → Default; en-GB first for the Jarvis feel, then en-US). */
export async function listVoices(): Promise<VoiceOption[]> {
  const s = speech();
  if (!s) return [];
  try {
    const voices = await s.getAvailableVoicesAsync();
    return voices
      .filter((v) => /^en[-_]/i.test(v.language))
      .map((v) => ({ id: v.identifier, name: v.name, quality: String(v.quality ?? 'Default'), language: v.language }))
      .sort(
        (a, b) =>
          (QUALITY_RANK[b.quality] ?? 0) - (QUALITY_RANK[a.quality] ?? 0) ||
          langRank(a.language) - langRank(b.language) ||
          a.name.localeCompare(b.name),
      );
  } catch {
    return [];
  }
}

function langRank(lang: string): number {
  const l = lang.replace('_', '-').toLowerCase();
  return l === 'en-gb' ? 0 : l === 'en-us' ? 1 : 2;
}

/** The voice to use when the person has not picked one: the best en-US, else the best English. */
export async function bestDefaultVoice(): Promise<VoiceOption | null> {
  const voices = await listVoices();
  const us = voices.filter((v) => v.language.replace('_', '-').toLowerCase() === 'en-us');
  return us[0] ?? voices[0] ?? null;
}

export function speak(
  text: string,
  opts: { voice?: string | null; rate?: number; pitch?: number; onDone?: () => void; onStart?: () => void },
): boolean {
  const s = speech();
  if (!s || !text.trim()) return false;
  try {
    s.speak(text, {
      language: 'en-US',
      voice: opts.voice ?? undefined,
      rate: opts.rate ?? 1,
      pitch: opts.pitch ?? 1,
      // Its own system session: never touch the app's (Twilio's) audio session.
      useApplicationAudioSession: false,
      onStart: () => opts.onStart?.(),
      onDone: () => opts.onDone?.(),
      onStopped: () => opts.onDone?.(),
      onError: () => opts.onDone?.(),
    });
    return true;
  } catch {
    opts.onDone?.();
    return false;
  }
}

export function stopSpeaking(): void {
  const s = speech();
  if (!s) return;
  s.stop().catch(() => {});
}

// ---------------------------------------------------------------- listening

export interface ListenHandlers {
  onTranscript: (text: string, isFinal: boolean) => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

let subs: { remove: () => void }[] = [];

function clearSubs() {
  for (const s of subs) {
    try {
      s.remove();
    } catch {
      // already gone
    }
  }
  subs = [];
}

/** Ask for microphone + speech permission. Resolves false when refused or unsupported. */
export async function requestListenPermission(): Promise<boolean> {
  const r = recognition();
  if (!r) return false;
  try {
    const res = await r.ExpoSpeechRecognitionModule.requestPermissionsAsync();
    return res.granted;
  } catch {
    return false;
  }
}

export async function startListening(handlers: ListenHandlers): Promise<boolean> {
  const r = recognition();
  if (!r) {
    handlers.onError('Voice input needs the newest app build from TestFlight.');
    return false;
  }
  const m = r.ExpoSpeechRecognitionModule;
  if (!(await requestListenPermission())) {
    handlers.onError('Microphone or speech recognition permission is off. Turn them on in Settings → DC Solar KC.');
    return false;
  }
  clearSubs();
  subs.push(
    m.addListener('result', (e) => {
      const text = e.results?.[0]?.transcript ?? '';
      handlers.onTranscript(text, e.isFinal);
    }),
    m.addListener('error', (e) => {
      // "no-speech" / "aborted" are normal when the button is let go quickly.
      if (e.error !== 'no-speech' && e.error !== 'aborted') handlers.onError(e.message || e.error);
    }),
    m.addListener('end', () => {
      clearSubs();
      if (Platform.OS === 'ios') {
        // Hand the audio session back so other audio (and Twilio later) starts clean.
        try {
          m.setAudioSessionActiveIOS(false, { notifyOthersOnDeactivation: true });
        } catch {
          // not fatal
        }
      }
      handlers.onEnd();
    }),
  );
  let onDevice = false;
  try {
    onDevice = m.supportsOnDeviceRecognition();
  } catch {
    onDevice = false;
  }
  try {
    m.start({
      lang: 'en-US',
      interimResults: true,
      continuous: true,
      requiresOnDeviceRecognition: onDevice,
      addsPunctuation: true,
      iosTaskHint: 'dictation',
      contextualStrings: ['DC Solar', 'Boardroom', 'Jarvis', 'Evergy', 'Enphase', 'Fronius', 'R&R', 'SunSmart', 'Cromwell', "Lee's Summit", 'QuickBooks'],
    });
    return true;
  } catch (e) {
    clearSubs();
    handlers.onError(e instanceof Error ? e.message : 'Could not start listening.');
    return false;
  }
}

/** Stop listening and let the recognizer deliver its final result (then `onEnd`). */
export function stopListening(): void {
  const r = recognition();
  if (!r) return;
  try {
    r.ExpoSpeechRecognitionModule.stop();
  } catch {
    // not running
  }
}

/** Stop at once, discarding what was heard. */
export function abortListening(): void {
  const r = recognition();
  if (!r) return;
  try {
    r.ExpoSpeechRecognitionModule.abort();
  } catch {
    // not running
  }
}
