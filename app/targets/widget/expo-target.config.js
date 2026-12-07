/**
 * DC Solar home-screen widget target (WidgetKit, SwiftUI — see index.swift).
 * Shares data with the app through the App Group defined in app.json.
 */
/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'widget',
  name: 'widget',
  displayName: 'DC Solar',
  bundleIdentifier: '.widget',
  deploymentTarget: '17.0',
  colors: {
    // Theme tokens from src/constants/theme.ts (sun / card / olive) —
    // the 2026-12-07 light cream / emerald / brass palette.
    $accent: '#C9A55C',
    $widgetBackground: '#FFFDF7',
    $olive: '#0F4D3A',
    $oliveDeep: '#0A3528',
    $oliveSoft: '#DFECE4',
  },
  entitlements: {
    'com.apple.security.application-groups':
      config.ios.entitlements['com.apple.security.application-groups'],
  },
});
