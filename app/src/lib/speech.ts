/**
 * Speech in and out for the assistant — the WEB side (build 43, 2026-12-07).
 * `speech.native.ts` is the phone side; both export the same shape.
 *
 * Output uses the browser's own `speechSynthesis`. Input on the web is the
 * text box (no microphone recognition here), so the listen functions report
 * "unavailable".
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

export function speechInputSupported(): boolean {
  return false;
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
  opts: { voice?: string | null; rate?: number; onDone?: () => void; onStart?: () => void },
): boolean {
  const s = synth();
  if (!s || !text.trim() || typeof SpeechSynthesisUtterance === 'undefined') return false;
  try {
    s.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = opts.rate ?? 1;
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
  return false;
}

export async function startListening(handlers: ListenHandlers): Promise<boolean> {
  handlers.onError('Voice input works in the iPhone app. Type here instead.');
  return false;
}

export function stopListening(): void {}

export function abortListening(): void {}
