import { View } from 'react-native';

/** The proposal preview on the web: the exact HTML the PDF prints, in a sandboxed iframe. */
export function HtmlPreview({ html, height = 900 }: { html: string; height?: number }) {
  return (
    <View style={{ height, width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#fff' }}>
      <iframe
        title="Proposal preview"
        srcDoc={html}
        sandbox="allow-same-origin"
        style={{ border: 0, width: '100%', height: '100%', background: '#fff' }}
      />
    </View>
  );
}
