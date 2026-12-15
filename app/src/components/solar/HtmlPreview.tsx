import { Text, View } from 'react-native';

import { colors } from '@/constants/theme';

/**
 * The proposal preview on the PHONE: react-native-webview (in the runtime-8
 * build). Required lazily, like components/board/LiveTalk.native.tsx, so an
 * older binary without the module shows a note instead of crashing.
 */
export function HtmlPreview({ html, height = 640 }: { html: string; height?: number }) {
  let WebView: typeof import('react-native-webview').WebView | null = null;
  try {
    WebView = (require('react-native-webview') as typeof import('react-native-webview')).WebView;
  } catch {
    WebView = null;
  }
  if (!WebView) {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: colors.textSecondary }}>Preview needs the latest app build. Create PDF still works.</Text>
      </View>
    );
  }
  return (
    <View style={{ height, width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#fff' }}>
      <WebView originWhitelist={['*']} source={{ html }} style={{ flex: 1 }} />
    </View>
  );
}
