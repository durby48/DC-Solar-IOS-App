import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';

/**
 * Web-only root HTML, rendered once in Node at static-export time (so no
 * browser APIs here). Everything is Expo Router's default except the colour:
 * the document itself is painted the app's cream page (2026-12-07 light
 * palette), so the instant before the bundle runs — and Safari's overscroll
 * bounce beyond the root view — never flashes a different colour.
 * `color-scheme: light` keeps native form controls and scrollbars light.
 */
export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
        <meta name="color-scheme" content="light" />
        <meta name="theme-color" content="#F6F0E1" />
        <ScrollViewStyleReset />
        <style dangerouslySetInnerHTML={{ __html: 'html,body{background:#F6F0E1}' }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
