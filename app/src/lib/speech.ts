/**
 * Speech in and out for the assistant — the WEB side (build 43, 2026-12-07).
 * `speech.native.ts` is the phone side; both export the same shape.
 *
 * Output uses the browser's own `speechSynthesis`.
 *
 * Input (2026-12-13, for the Boardroom on app.dcsolarkc.com): the browser's
 * Web Speech recognizer (`SpeechRecognition` / `webkitSpeechRecognition` —
 * Chrome, Edge and Safari have it; Firefox does not). Where it is missing the
 * listen functions report "unavailable" and screens fall back to typing.
 * Chrome sends the audio to Google for recognition; the browser asks for the
 * microphone the first time.
 */

export interface VoiceOption {
  id: string;
  name: string;
  /** 'Premium' | 'Enhanced' | 'Default' */
  quality: string;
  language: string;
}

export interface ListenHandlers {
  onTranscript: (text: string, isFinal: boolean) => void;
  onEnd: () => void;
  onError: (message: string) => void;
}

function synth(): SpeechSynthesis | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis ?? null;
}

export function speechOutputSupported(): boolean {
  return synth() !== null;
}

// Minimal typing for the Web Speech recognizer (not in every TS DOM lib).
interface WebRecognitionResult { isFinal: boolean; 0: { transcript: string } }
interface WebRecognitionEvent { resultIndex: number; results: { length: number; [i: number]: WebRecognitionResult } }
interface WebRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: WebRecognitionEvent) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type WebRecognitionCtor = new () => WebRecognition;

function recognitionCtor(): WebRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: WebRecognitionCtor; webkitSpeechRecognition?: WebRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechInputSupported(): boolean {
  return recognitionCtor() !== null;
}

function browserVoices(): SpeechSynthesisVoice[] {
  return synth()?.getVoices() ?? [];
}

/** Voices load asynchronously in Chrome; wait briefly for them. */
async function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  const s = synth();
  if (!s) return [];
  const now = s.getVoices();
  if (now.length) return now;
  return new Promise((resolve) => {
    const done = () => resolve(s.getVoices());
    const t = setTimeout(done, 1200);
    s.addEventListener?.('voiceschanged', () => {
      clearTimeout(t);
      done();
    }, { once: true });
  });
}

function qualityOf(v: SpeechSynthesisVoice): string {
  return /premium|natural|neural|online/i.test(v.name) ? 'Enhanced' : 'Default';
}

export async function listVoices(): Promise<VoiceOption[]> {
  const voices = await loadVoices();
  return voices
    .filter((v) => /^en[-_]/i.test(v.lang))
    .map((v) => ({ id: v.voiceURI, name: v.name, quality: qualityOf(v), language: v.lang }))
    .sort((a, b) => (a.quality === b.quality ? a.name.localeCompare(b.name) : a.quality === 'Enhanced' ? -1 : 1));
}

export async function bestDefaultVoice(): Promise<VoiceOption | null> {
  const voices = await listVoices();
  return voices.find((v) => v.language.toLowerCase() === 'en-us') ?? voices[0] ?? null;
}

export function speak(
  text: string,
  opts: { voice?: string | null; rate?: number; pitch?: number; onDone?: () => void; onStart?: () => void },
): boolean {
  const s = synth();
  if (!s || !text.trim() || typeof SpeechSynthesisUtterance === 'undefined') return false;
  try {
    s.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = opts.rate ?? 1;
    u.pitch = opts.pitch ?? 1;
    const voice = opts.voice ? browserVoices().find((v) => v.voiceURI === opts.voice) : undefined;
    if (voice) u.voice = voice;
    u.onstart = () => opts.onStart?.();
    u.onend = () => opts.onDone?.();
    u.onerror = () => opts.onDone?.();
    s.speak(u);
    return true;
  } catch {
    opts.onDone?.();
    return false;
  }
}

export function stopSpeaking(): void {
  try {
    synth()?.cancel();
  } catch {
    // nothing speaking
  }
}

export async function requestListenPermission(): Promise<boolean> {
  // The browser asks for the microphone itself when recognition starts.
  return speechInputSupported();
}

let active: WebRecognition | null = null;

export async function startListening(handlers: ListenHandlers): Promise<boolean> {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    handlers.onError('Voice input needs Chrome, Edge or Safari. Type here instead.');
    return false;
  }
  try {
    active?.abort();
  } catch {
    // none running
  }
  const rec = new Ctor();
  active = rec;
  rec.lang = 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  let finalText = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += `${r[0].transcript} `;
      else interim += r[0].transcript;
    }
    const text = `${finalText}${interim}`.replace(/\s+/g, ' ').trim();
    handlers.onTranscript(text, interim === '');
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    handlers.onError(
      e.error === 'not-allowed' || e.error === 'service-not-allowed'
        ? 'The browser blocked the microphone. Allow it for this site, or type instead.'
        : e.message || `Voice input stopped (${e.error}).`,
    );
  };
  rec.onend = () => {
    if (active === rec) active = null;
    handlers.onEnd();
  };
  try {
    rec.start();
    return true;
  } catch (e) {
    active = null;
    handlers.onError(e instanceof Error ? e.message : 'Could not start listening.');
    return false;
  }
}

/** Stop and let the recognizer deliver its final result (then `onEnd`). */
export function stopListening(): void {
  try {
    active?.stop();
  } catch {
    // not running
  }
}

/** Stop at once, discarding what was heard. */
export function abortListening(): void {
  try {
    active?.abort();
  } catch {
    // not running
  }
}
