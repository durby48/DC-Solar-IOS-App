/**
 * Phone stub: the native app never bundles @elevenlabs/client. A live call on
 * the phone runs the web LiveCallView inside a WebView (LiveTalk.native.tsx).
 */
export function LiveCallView(_props: { token: string; agentName: string; onEnded: (reason: string) => void }) {
  return null;
}
