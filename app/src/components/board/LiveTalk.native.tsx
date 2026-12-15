/**
 * "Talk live" sheet — PHONE. Gets a token for the seat, then opens
 * app.dcsolarkc.com/voice-call in a WebView that runs the ElevenLabs session
 * (WKWebView has the mic once the app has mic permission). The page tells us
 * when the call ends.
 *
 * GUARDED like speech.native.ts: react-native-webview's native half only
 * exists from the build that added it (runtime 8). On an older binary the
 * button says to update instead of crashing.
 */

import { requireOptionalNativeModule } from 'expo';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, UIManager, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText, Button } from '@/components/ui';
import { colors, spacing } from '@/constants/theme';
import { stopBoardVoice } from '@/lib/boardVoice';
import { getCallSession, isLive } from '@/lib/callSession';
import { fetchVoiceToken, voiceCallUrl } from '@/lib/liveVoice';

export type LiveTalkTarget = { key: string; name: string } | null;

function webViewAvailable(): boolean {
  // react-native-webview is a Fabric view (RNCWebView), not an Expo module.
  try {
    return Boolean(UIManager.hasViewManagerConfig?.('RNCWebView')) || Boolean(requireOptionalNativeModule('RNCWebViewModule'));
  } catch {
    return false;
  }
}

export function LiveTalk({ target, onClose }: { target: LiveTalkTarget; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUrl(null);
    setError(null);
    if (!target) return;
    if (!webViewAvailable()) {
      setError('Live talk needs the newest version of the app. Update from TestFlight, or use app.dcsolarkc.com on your computer.');
      return;
    }
    if (isLive(getCallSession())) {
      setError('Finish your phone call first, then start the live talk.');
      return;
    }
    stopBoardVoice();
    let live = true;
    void fetchVoiceToken(target.key).then((r) => {
      if (!live) return;
      if (r.ok) setUrl(voiceCallUrl({ token: r.token, agentKey: target.key, name: target.name }));
      else setError(r.message);
    });
    return () => {
      live = false;
    };
  }, [target]);

  // Lazy so an older binary never touches the native view.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const WebView = url ? (require('react-native-webview') as typeof import('react-native-webview')).WebView : null;

  return (
    <Modal visible={!!target} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.sheet, { paddingBottom: insets.bottom }]}>
        {url && WebView ? (
          <WebView
            source={{ uri: url }}
            style={styles.web}
            originWhitelist={['https://*']}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="grant"
            javaScriptEnabled
            onMessage={(e) => {
              try {
                const m = JSON.parse(e.nativeEvent.data) as { type?: string };
                if (m.type === 'ended') onClose();
              } catch {
                // not ours
              }
            }}
            onError={() => setError('Could not load the call page. Check the connection and try again.')}
          />
        ) : error ? (
          <View style={styles.center}>
            <AppText align="center">{error}</AppText>
            <Button label="Close" variant="secondary" onPress={onClose} />
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accentPrimary} />
            <AppText variant="caption" color={colors.textMuted}>
              Calling {target?.name ?? ''}...
            </AppText>
          </View>
        )}
        {url ? <Button label="Close" variant="ghost" onPress={onClose} /> : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.surface },
  web: { flex: 1, backgroundColor: colors.surface },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
});
