/**
 * The bottom tab bar's size (2026-10-09, Carson: "make the bottom nav bar fit
 * a little bit better"). It was a flat 62 pt INCLUDING the iPhone's home-bar
 * inset (34 pt), which left the icons and labels 28 pt to share. Now the bar
 * is content PLUS that inset: 62 pt since 2026-12-28 (56 cut the labels off:
 * 6 above, 5 + 5 around the button, a 28 pt icon and a 14 pt label). The keypad button reads the same
 * number to sit just above the bar (components/KeypadFab).
 */
export const TAB_BAR_CONTENT = 62;

export function tabBarHeight(bottomInset: number): number {
  return TAB_BAR_CONTENT + bottomInset;
}
