/**
 * The pure-JS QR encoder inside the `qrcode` package (2026-12-09, business
 * card). We import the core directly, not the package root: the root pulls in
 * the Node / canvas renderers, which Metro does not need on a phone. We draw
 * the modules ourselves with react-native-svg (components/QrCode.tsx).
 */
declare module 'qrcode/lib/core/qrcode' {
  interface BitMatrix {
    size: number;
    data: Uint8Array;
    get(row: number, col: number): number;
  }
  export function create(
    text: string,
    options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'; version?: number },
  ): { modules: BitMatrix; version: number };
}
