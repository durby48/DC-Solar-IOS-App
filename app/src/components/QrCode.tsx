import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { create } from 'qrcode/lib/core/qrcode';

/**
 * A QR code drawn with react-native-svg (2026-12-09, business card).
 *
 * The matrix comes from the `qrcode` package's pure-JS core, so this works on
 * the phone, on the web and with no signal at all. Every dark module goes into
 * ONE path (a rectangle per run of dark squares), so a dense code is one
 * native view, not thousands.
 *
 * Always dark on white with a 4-module quiet zone: phone cameras need the
 * contrast and the margin, whatever the theme around it looks like.
 */
export function QrCode({
  value,
  size,
  color = '#000000',
  background = '#FFFFFF',
  errorCorrectionLevel = 'M',
}: {
  value: string;
  size: number;
  color?: string;
  background?: string;
  errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H';
}) {
  const drawn = useMemo(() => {
    try {
      const { modules } = create(value, { errorCorrectionLevel });
      const n = modules.size;
      let d = '';
      // One rectangle per horizontal run of dark modules: fewer seams, shorter path.
      for (let row = 0; row < n; row += 1) {
        let col = 0;
        while (col < n) {
          if (!modules.get(row, col)) {
            col += 1;
            continue;
          }
          const start = col;
          while (col < n && modules.get(row, col)) col += 1;
          d += `M${start + 4} ${row + 4}h${col - start}v1h-${col - start}z`;
        }
      }
      return { d, cells: n + 8 };
    } catch {
      return null;
    }
  }, [value, errorCorrectionLevel]);

  if (!drawn) return <View style={{ width: size, height: size, backgroundColor: background }} />;

  return (
    <Svg width={size} height={size} viewBox={`0 0 ${drawn.cells} ${drawn.cells}`}>
      <Rect x={0} y={0} width={drawn.cells} height={drawn.cells} fill={background} />
      <Path d={drawn.d} fill={color} />
    </Svg>
  );
}
