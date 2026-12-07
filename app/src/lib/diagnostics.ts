/**
 * Client diagnostics — the phone's side of "why did that not work?"
 * (2026-09-08). Writes one small row to `client_diagnostics` per event so a
 * failure on Devon's iPhone can be read from a desk: voice registration
 * outcomes, incoming-call invites, notification taps and JS crashes.
 *
 * RULES, enforced here and not just hoped for:
 *   - never a token, secret, message body or customer record; `detail` is
 *     a flat object of short strings/numbers/booleans, clipped to 300 chars
 *     per value and 12 keys;
 *   - never throws and never awaits in the caller's way — fire and forget;
 *   - in development it also prints to the console with a `[diag]` tag so
 *     the same event is visible in Metro.
 *
 * No platform variants, no runtime import of any `lib/voice*` file.
 *
 * Phone reports (Developer Tools, 2026-10-08) read these rows: `app_open`
 * once per launch (which version/update the device runs), `js_error` for
 * uncaught errors too (not only the error screen), and `request_error` for a
 * failed request (path + status only). The web app reports as well, except
 * in development. Nothing is written while a developer is viewing as someone.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { AppState, Platform } from 'react-native';

import { getViewAsPerson } from '@/lib/devViewState';
import { setRequestProblemHook, supabase } from '@/lib/supabase';

const COMPANY = 'dc-solar';
const MAX_KEYS = 12;
const MAX_VALUE = 300;

export type DiagnosticKind =
  | 'voice_register'
  | 'voice_unregister'
  | 'voice_invite'
  | 'notification_tap'
  | 'js_error'
  | 'app_open'
  | 'request_error';

type Scalar = string | number | boolean | null | undefined;

function clip(value: Scalar): string | number | boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE - 1)}…` : value;
  return value;
}

/** "1.4.2 (30)" — the store version and the native build number. */
export function appVersionLabel(): string {
  const version = Constants.expoConfig?.version ?? '?';
  // `Constants.nativeBuildVersion` is deprecated in SDK 57 and came back
  // empty on build 30 (every row read "1.0.0 (?)"). expo-application is in
  // node_modules transitively; guarded because a build that did not link it
  // would throw on the require.
  let build: string | null = null;
  try {
    // deno-lint-ignore no-explicit-any
    build = (require('expo-application') as { nativeBuildVersion?: string | null }).nativeBuildVersion ?? null;
  } catch {
    build = null;
  }
  return `${version} (${build ?? Constants.nativeBuildVersion ?? '?'})`;
}

/** "3 · 932156b5" — runtime + the first 8 chars of the running OTA update. */
export function runtimeLabel(): string {
  try {
    const runtime = Updates.runtimeVersion ?? '?';
    const update = Updates.updateId ? Updates.updateId.slice(0, 8) : 'embedded';
    return `${runtime} · ${update}`;
  } catch {
    return '?';
  }
}

type Row = {
  kind: DiagnosticKind;
  ok: boolean | null;
  detail: Record<string, string | number | boolean | null>;
  app_version: string;
  runtime: string;
};

function cleanDetail(detail: Record<string, Scalar>): Record<string, string | number | boolean | null> {
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(detail).slice(0, MAX_KEYS)) clean[key] = clip(value);
  return clean;
}

/** Insert one row as the signed-in person. Resolves false (never throws) when it could not. */
async function insertRow(row: Row): Promise<boolean> {
  try {
    const { data } = await supabase.auth.getSession();
    const email = data.session?.user?.email;
    if (!email) return false;
    const { error } = await supabase.from('client_diagnostics').insert({
      company: COMPANY,
      email: email.toLowerCase(),
      kind: row.kind,
      ok: row.ok,
      detail: row.detail,
      app_version: row.app_version,
      runtime: row.runtime,
      platform: Platform.OS,
    });
    return !error;
  } catch {
    // Diagnostics must never become the problem.
    return false;
  }
}

export function reportDiagnostic(kind: DiagnosticKind, ok: boolean | null, detail: Record<string, Scalar> = {}): void {
  const clean = cleanDetail(detail);
  if (__DEV__) {
    console.log(`[diag] ${kind} ${ok === null ? '' : ok ? 'ok' : 'FAIL'}`, clean);
  }
  if (Platform.OS === 'web' && __DEV__) return;
  if (getViewAsPerson()) return;
  void insertRow({ kind, ok, detail: clean, app_version: appVersionLabel(), runtime: runtimeLabel() });
}

/*
 * Crashes that kill the app (2026-12-07). A fatal JS error in a release
 * build ends the process right after the global handler hands it on, so the
 * async getSession + insert above never finished and fatal crashes left no
 * row. Now (native only):
 *   - the fatal error is written to AsyncStorage as a "pending crash" AND
 *     inserted, and the default handler is held back until both settle or
 *     FATAL_WAIT_MS passes;
 *   - next launch, once someone is signed in, pending crashes are inserted as
 *     `js_error` with fatal=true, recovered_from='previous_launch', and only
 *     then cleared;
 *   - a tiny launch marker (written at capture install, before sign-in, and
 *     updated on foreground/background) tells the next `app_open` whether the
 *     previous session ended while in the foreground — a native crash or an
 *     out-of-memory kill never reaches the JS handler at all.
 * Module state below is only ever touched from plain functions (never aliased
 * and cleared inside a component or hook — HANDOFF lesson 2026-11-08).
 */
const PENDING_KEY = 'diag.pendingCrashes';
/** Last signed-in email on this phone — only a hint for the no-session crash report. */
const EMAIL_HINT_KEY = 'diag.lastEmail';
const LAUNCH_KEY = 'diag.launch';
const MAX_PENDING = 3;
const FATAL_WAIT_MS = 1500;

type PendingCrash = Row & { at: string };
type LaunchMarker = { at: string; runtime: string; foreground: boolean };
type PreviousLaunch = { pending: PendingCrash[]; marker: LaunchMarker | null };

/** Crashes written this launch (so one setItem writes them all, no read first). */
let crashesThisLaunch: PendingCrash[] = [];
let previousLaunch: Promise<PreviousLaunch> | null = null;

function readPreviousLaunch(): Promise<PreviousLaunch> {
  if (previousLaunch) return previousLaunch;
  previousLaunch = (async (): Promise<PreviousLaunch> => {
    if (Platform.OS === 'web') return { pending: [], marker: null };
    try {
      const [[, pendingRaw], [, markerRaw]] = await AsyncStorage.multiGet([PENDING_KEY, LAUNCH_KEY]);
      const pendingParsed: unknown = pendingRaw ? JSON.parse(pendingRaw) : [];
      const markerParsed: unknown = markerRaw ? JSON.parse(markerRaw) : null;
      const pending = Array.isArray(pendingParsed) ? (pendingParsed as PendingCrash[]).slice(0, MAX_PENDING) : [];
      const marker =
        markerParsed && typeof markerParsed === 'object' ? (markerParsed as LaunchMarker) : null;
      return { pending, marker };
    } catch {
      return { pending: [], marker: null };
    }
  })();
  return previousLaunch;
}

function writeLaunchMarker(foreground: boolean): void {
  if (Platform.OS === 'web') return;
  const marker: LaunchMarker = { at: new Date().toISOString(), runtime: runtimeLabel(), foreground };
  AsyncStorage.setItem(LAUNCH_KEY, JSON.stringify(marker)).catch(() => {});
}

let launchMarkerInstalled = false;

let preAuthSent = false;

/**
 * 2026-12-07: phones that crash BEFORE sign-in (Garrett/Harry/Tyler, iOS 27) could
 * never report — inserts need a session. At the very start of a launch, if the last
 * launch died (a saved fatal JS error, or it ended while on screen = native crash /
 * memory kill), post it to the `crash-report` function with only the anon key.
 * The signed-in flush (flushPendingCrashes) still runs later; rows from here are
 * tagged `unverified:<email hint>` + via=crash-report, so duplicates are obvious.
 */
function sendPreAuthReport(prev: PreviousLaunch): void {
  if (preAuthSent || Platform.OS === 'web') return;
  preAuthSent = true;
  const diedOnScreen = prev.marker?.foreground === true;
  if (!prev.pending.length && !diedOnScreen) return;
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
  const key = process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '';
  if (!url || !key) return;
  void (async () => {
    try {
      const hint = await AsyncStorage.getItem(EMAIL_HINT_KEY).catch(() => null);
      const reports: { kind: string; detail: Record<string, Scalar>; app_version: string; runtime: string }[] = [];
      for (const crash of prev.pending.slice(0, 3)) {
        reports.push({
          kind: 'js_error',
          detail: { ...(crash.detail as Record<string, Scalar>), fatal: true, recovered_from: 'previous_launch', crashed_at: crash.at },
          app_version: crash.app_version ?? '?',
          runtime: crash.runtime ?? '?',
        });
      }
      reports.push({
        kind: 'launch_report',
        detail: {
          os: String(Platform.Version ?? ''),
          prev_ended_in_foreground: diedOnScreen,
          prev_started_at: prev.marker?.at ?? null,
          prev_runtime: prev.marker?.runtime ?? null,
          prev_js_crashes: prev.pending.length,
        },
        app_version: appVersionLabel(),
        runtime: runtimeLabel(),
      });
      await fetch(`${url}/functions/v1/crash-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` },
        body: JSON.stringify({ email_hint: hint ?? '', platform: Platform.OS, reports }),
      });
    } catch {
      // Diagnostics must never become the problem.
    }
  })();
}

/** Read last launch's marker first, then start this launch's — before sign-in. */
function installLaunchMarker(): void {
  if (launchMarkerInstalled || Platform.OS === 'web') return;
  launchMarkerInstalled = true;
  void readPreviousLaunch().then((prev) => {
    sendPreAuthReport(prev);
    writeLaunchMarker(AppState.currentState !== 'background');
    AppState.addEventListener('change', (state) => {
      if (state === 'active') writeLaunchMarker(true);
      else if (state === 'background') writeLaunchMarker(false);
    });
  });
}

/** Persist and send a fatal error; resolves when both settled (or failed). */
function recordFatal(detail: Record<string, Scalar>): Promise<void> {
  const crash: PendingCrash = {
    kind: 'js_error',
    ok: false,
    detail: cleanDetail(detail),
    app_version: appVersionLabel(),
    runtime: runtimeLabel(),
    at: new Date().toISOString(),
  };
  crashesThisLaunch = [...crashesThisLaunch, crash].slice(-MAX_PENDING);
  const toStore = crashesThisLaunch;
  const stored = AsyncStorage.setItem(PENDING_KEY, JSON.stringify(toStore)).catch(() => {});
  if (getViewAsPerson()) return stored;
  const sent = insertRow(crash).then(async (ok) => {
    if (!ok) return;
    // Sent now — don't send it again next launch.
    await stored;
    crashesThisLaunch = crashesThisLaunch.filter((c) => c !== crash);
    try {
      if (crashesThisLaunch.length) await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(crashesThisLaunch));
      else await AsyncStorage.removeItem(PENDING_KEY);
    } catch {
      // next launch may send a duplicate; it carries the same crash_id
    }
  });
  return Promise.all([stored, sent]).then(() => undefined);
}

/** Send last launch's fatal crashes (signed in only); clear them once all landed. */
async function flushPendingCrashes(pending: PendingCrash[]): Promise<void> {
  if (!pending.length || getViewAsPerson()) return;
  let allSent = true;
  for (const crash of pending) {
    const ok = await insertRow({
      kind: 'js_error',
      ok: false,
      detail: cleanDetail({ ...crash.detail, fatal: true, recovered_from: 'previous_launch', crashed_at: crash.at }),
      app_version: crash.app_version ?? '?',
      runtime: crash.runtime ?? '?',
    });
    if (!ok) allSent = false;
  }
  if (!allSent) return;
  try {
    // Keep anything this launch already added.
    if (crashesThisLaunch.length) await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(crashesThisLaunch));
    else await AsyncStorage.removeItem(PENDING_KEY);
  } catch {
    // tried again next launch
  }
}

let appOpenSent = false;

/** One `app_open` per launch — as soon as somebody is signed in. */
export function reportAppOpen(): void {
  installLaunchMarker();
  const send = () => {
    if (appOpenSent) return;
    appOpenSent = true;
    void readPreviousLaunch().then(({ pending, marker }) => {
      reportDiagnostic('app_open', true, {
        os: String(Platform.Version ?? ''),
        // The last session died with a JS crash we caught…
        prev_crashed: pending.length > 0,
        prev_crash_count: pending.length || undefined,
        // …or ended while on screen (native crash, out-of-memory kill).
        prev_ended_in_foreground: marker ? marker.foreground : undefined,
        prev_started_at: marker?.at,
        prev_runtime: marker?.runtime,
      });
      void flushPendingCrashes(pending);
    });
  };
  const rememberEmail = (email: string | undefined) => {
    if (email && Platform.OS !== 'web') AsyncStorage.setItem(EMAIL_HINT_KEY, email.toLowerCase()).catch(() => {});
  };
  void supabase.auth.getSession().then(({ data }) => {
    if (data.session) {
      rememberEmail(data.session.user?.email);
      send();
    }
  });
  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN') {
      rememberEmail(session?.user?.email);
      send();
    }
  });
}

let captureInstalled = false;
let problemsThisLaunch = 0;
const lastByKey = new Map<string, number>();

/** At most one row per kind+place a minute, and 25 a launch. */
function throttled(key: string): boolean {
  const now = Date.now();
  if (problemsThisLaunch >= 25) return true;
  const last = lastByKey.get(key) ?? 0;
  if (now - last < 60_000) return true;
  lastByKey.set(key, now);
  problemsThisLaunch += 1;
  return false;
}

/**
 * Uncaught JS errors (native global handler / web window events) and failed
 * requests, into client_diagnostics. Installed once from the root layout.
 */
export function installProblemCapture(): void {
  if (captureInstalled) return;
  captureInstalled = true;
  installLaunchMarker();

  setRequestProblemHook(({ path, method, status }) => {
    if (throttled(`req:${method}:${path}`)) return;
    reportDiagnostic('request_error', false, { path, method, status });
  });

  const record = (message: string, stack: string, fatal: boolean | null) => {
    if (throttled(`js:${message.slice(0, 80)}`)) return;
    reportDiagnostic('js_error', false, {
      message,
      stack: stack.split('\n').slice(0, 6).join(' | '),
      fatal,
      uncaught: true,
    });
  };

  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    window.addEventListener('error', (e) => {
      record(String(e.message ?? 'error'), String((e.error as Error | undefined)?.stack ?? ''), null);
    });
    window.addEventListener('unhandledrejection', (e) => {
      const reason = e.reason as Error | string | undefined;
      record(
        typeof reason === 'string' ? reason : String(reason?.message ?? 'unhandled rejection'),
        typeof reason === 'string' ? '' : String(reason?.stack ?? ''),
        null,
      );
    });
    return;
  }

  type Handler = (error: Error, isFatal?: boolean) => void;
  const errorUtils = (globalThis as { ErrorUtils?: { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void } })
    .ErrorUtils;
  if (!errorUtils) return;
  const previous = errorUtils.getGlobalHandler();
  errorUtils.setGlobalHandler((error, isFatal) => {
    let handedOn = false;
    const handOn = () => {
      if (handedOn) return;
      handedOn = true;
      previous?.(error, isFatal);
    };
    if (!isFatal) {
      try {
        record(String(error?.message ?? error), String(error?.stack ?? ''), false);
      } catch {
        // fall through to the default handler
      }
      handOn();
      return;
    }
    // Fatal: the default handler ends the app, so persist + send first and
    // hand on when both settle or after FATAL_WAIT_MS — whichever is first.
    try {
      const message = String(error?.message ?? error);
      const done = recordFatal({
        message,
        stack: String(error?.stack ?? '').split('\n').slice(0, 6).join(' | '),
        fatal: true,
        uncaught: true,
        crash_id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      });
      const timer = setTimeout(handOn, FATAL_WAIT_MS);
      done.then(
        () => {
          clearTimeout(timer);
          handOn();
        },
        () => {
          clearTimeout(timer);
          handOn();
        },
      );
    } catch {
      handOn();
    }
  });
}
