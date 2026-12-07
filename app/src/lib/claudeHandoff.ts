import * as Clipboard from 'expo-clipboard';
import { Linking, Platform } from 'react-native';

import type { AssistantContext } from '@/lib/assistant';

/**
 * Jarvis → the Claude app (2026-12-07). NO Anthropic API, no server call.
 *
 * Jarvis captures what Devon says (on-device speech recognition) and hands it
 * to Claude:
 *   • askClaude          → copies the text, opens the Claude app (`claude://`),
 *                          Devon pastes and sends; the DC Solar connector
 *                          (docs/CLAUDE_CONNECTOR.md) gives Claude the business data.
 *   • sendToClaudeCode   → opens a new Claude Code session composer prefilled
 *                          with the text, on this app's repo (app changes, builds).
 *
 * URL scheme: support.claude.com/en/articles/14898120 — `claude://` opens the
 * app; `claude://code/new?q=…&repo=owner%2Fname` (all values URL-encoded) opens
 * the Code composer; universal link https://claude.ai/code/new?… takes the same
 * parameters. A prefill for a plain CHAT (`claude.ai/new?q=`) is not documented
 * for mobile, so the chat path uses the clipboard instead.
 * app.json lists "claude" in LSApplicationQueriesSchemes so canOpenURL works.
 */

export const CLAUDE_CODE_REPO = 'durby48/DC-Solar-IOS-App';
const CODE_PREFIX = 'From Devon via DC Solar app Jarvis: ';
const CHAT_WEB = 'https://claude.ai/new';

/** "(Open record: /crm/<id>)" — only when a customer, lead or job is open. Names would need a server call. */
export function contextNote(context: AssistantContext | null | undefined): string | null {
  if (!context) return null;
  if (!context.customerId && !context.leadId && !context.jobId) return null;
  const route =
    context.route && context.route !== '/'
      ? context.route
      : context.customerId
        ? `/crm/${context.customerId}`
        : context.leadId
          ? `/leads/${context.leadId}`
          : `/job/${context.jobId}`;
  return `(Open record: ${route})`;
}

export function withContext(text: string, context: AssistantContext | null | undefined): string {
  const note = contextNote(context);
  return note ? `${text.trim()}\n\n${note}` : text.trim();
}

function openInNewTab(url: string) {
  const w = typeof window !== 'undefined' ? window : undefined;
  if (w?.open) w.open(url, '_blank', 'noopener');
  else void Linking.openURL(url);
}

/** Opens the native URL if the Claude app is installed, else the https fallback. */
async function openClaude(appUrl: string, webUrl: string): Promise<'app' | 'web'> {
  if (Platform.OS === 'web') {
    openInNewTab(webUrl);
    return 'web';
  }
  let installed = false;
  try {
    installed = await Linking.canOpenURL(appUrl);
  } catch {
    installed = false;
  }
  if (installed) {
    try {
      await Linking.openURL(appUrl);
      return 'app';
    } catch {
      // fall through to the web
    }
  }
  await Linking.openURL(webUrl);
  return 'web';
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

/** Copy the request and open Claude (chat). Devon pastes and sends there. */
export async function askClaude(fullText: string): Promise<{ copied: boolean; opened: 'app' | 'web' }> {
  // Start the copy before opening: on the web the new tab must open inside the tap.
  const copying = copyText(fullText);
  const opened = await openClaude('claude://', CHAT_WEB);
  return { copied: await copying, opened };
}

export function claudeCodeQuery(fullText: string): string {
  return `q=${encodeURIComponent(CODE_PREFIX + fullText)}&repo=${encodeURIComponent(CLAUDE_CODE_REPO)}`;
}

/** Open a new Claude Code session on this app's repo, prefilled. The text is copied too, as a safety net. */
export async function sendToClaudeCode(fullText: string): Promise<{ copied: boolean; opened: 'app' | 'web' }> {
  const copying = copyText(CODE_PREFIX + fullText);
  const query = claudeCodeQuery(fullText);
  const opened = await openClaude(`claude://code/new?${query}`, `https://claude.ai/code/new?${query}`);
  return { copied: await copying, opened };
}
