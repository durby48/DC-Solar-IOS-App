/**
 * /voice-call — the page the PHONE opens in a WebView for a live Boardroom
 * talk (components/board/LiveTalk.native.tsx). The token, seat and name ride
 * in the #hash; the page clears it from the address bar at once. When the
 * call ends it tells the app, which closes the sheet.
 *
 * Opened by hand in a browser with no token, it just points to the Boardroom.
 */

import { Stack, router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { LiveCallView } from '@/components/board/LiveCallView';
import { AppText, Button } from '@/components/ui';
import { colors, spacing } from '@/constants/theme';

type Params = { token: string; name: string; embedded: boolean } | null;

function readHash(): Params {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const h = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = h.get('t');
  if (!token) return null;
  try {
    window.history.replaceState(null, '', window.location.pathname);
  } catch {
    // ignore
  }
  return { token, name: h.get('n') || 'Boardroom', embedded: h.get('embed') === '1' };
}

function tellApp(type: string) {
  const w = window as unknown as { ReactNativeWebView?: { postMessage: (s: string) => void } };
  w.ReactNativeWebView?.postMessage(JSON.stringify({ type }));
}

export default function VoiceCallScreen() {
  const [params, setParams] = useState<Params>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setParams(readHash());
    setReady(true);
  }, []);

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false, title: params?.name ?? 'Live talk' }} />
      {params ? (
        <>
          <AppText variant="title" align="center" style={styles.title}>
            {params.name}
          </AppText>
          <LiveCallView
            token={params.token}
            agentName={params.name}
            onEnded={() => {
              if (params.embedded) tellApp('ended');
              else router.replace('/boardroom' as never);
            }}
          />
        </>
      ) : ready ? (
        <View style={styles.center}>
          <AppText align="center">Start a live talk from a seat in the Boardroom.</AppText>
          <Button label="Open the Boardroom" onPress={() => router.replace('/boardroom' as never)} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.surface, paddingTop: spacing.lg },
  title: { marginBottom: spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
});
