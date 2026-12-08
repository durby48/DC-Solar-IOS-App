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
    // the 2026-12-08 "Truck wrap" palette (cream / evergreen / gold).
    $accent: '#C9A55C',
    $widgetBackground: '#FFFDF7',
    $olive: '#1F4D36',
    $oliveDeep: '#123324',
    $oliveSoft: '#E2EBDC',
  },
  entitlements: {
    'com.apple.security.application-groups':
      config.ios.entitlements['com.apple.security.application-groups'],
  },
});
