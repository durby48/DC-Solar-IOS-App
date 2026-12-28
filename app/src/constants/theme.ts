/**
 * DC Solar KC brand theme — "Truck wrap" (2026-12-08). Retunes the 2026-12-07
 * "Cream & emerald" light palette to the company's Evergreen & Dark Gold
 * truck wrap and the new logo pack (evergreen skyline lockup, antique-gold
 * sun dot, sage + gold bed stripe). Values moved; no key was removed.
 *
 * The truck palette, and where each colour lives here:
 *   Evergreen     #1F4D36  the brand lead — olive, oliveGround, accentPrimary,
 *                          surfaceInverse (headers, the Home band, the plaque)
 *   Skyline deep  #123324  the darkest green — oliveDeep (text on oliveSoft)
 *   Sage stripe   #6E8F58  `sage` — stripes, edges, icons: decoration ONLY
 *   Antique gold  #94702C  `gold` — rules, edges, icons on cream; not small text
 *   Gold on dark  #C9A55C  `sun` / `accentAction` — the action pill fill
 *   Cream         #F6F0E1  the page; #FFFDF7 card; ink #1F2A24
 *
 * The app is LIGHT: a warm cream page, an almost-white card, evergreen for
 * the brand grounds (the Home band, headers, the plaque, the call screen) and
 * gold for the thing you tap. Meaning is carried by muted jewel tones —
 * oxblood, navy, brass, olive, teal for the five hubs; slate, indigo, plum,
 * teal, steel blue, brass, terracotta, leaf and evergreen for the pipeline
 * stages — each as a pale fill with dark text. Nothing neon.
 *
 * HOW THE NAMES SURVIVED THREE RETUNES. Screens reference the literal names
 * (`cream`, `ink`, `white`, `olive`…) about 1,500 times, so the NAMES stayed
 * and the VALUES moved — dark in September, light on 12-07, truck colours now:
 *
 *   cream / canvas / surfaceAlt   the page (cream)
 *   card / surface                a raised card (near-white)
 *   surfaceSunk                   a well or input INSIDE a card (a shade
 *                                 darker cream, the way iOS light mode does it)
 *   ink / inkSoft / textMuted     dark body / supporting / quiet text
 *   white / textOnDark            #FFFFFF / #FFFDF7 — text on the solid dark
 *                                 grounds (evergreen, hub grounds) and on badges
 *   <hue>Soft / <hue>Tint         a pale tinted chip fill
 *   <hue>                         the jewel tone: icons, edges, text on cream,
 *                                 AND a solid fill under `textInverse`
 *   <hue>Deep                     a DARKER variant — text on <hue>Soft
 *
 * The tokens added for the dark flip keep their JOB, so the call sites that
 * use them stay right without edits:
 *   textInverse    text for anything sitting ON a <hue> fill — a selected
 *                  chip, an ocean pill, a hub-coloured FAB. LIGHT now.
 *   textOnAction   dark text on the gold action pill (`sun` / `accentAction`).
 *   oliveGround and hub*Ground — the solid dark grounds for white text.
 *   textOnDarkSoft / brassOnDark — the quieter text and the gold accent ON
 *                  evergreen; `oliveDeep` and `sun` are too dark there.
 *   sage / gold (2026-12-08) — the truck's stripe colours, for DECORATION:
 *                  stripes, rules, edges, icons. Neither is a <hue> in the
 *                  sense below (both are under 4.5:1 on the page), so never
 *                  small text and never a fill under textInverse. Sage AS
 *                  TEXT is `sageDeep`; gold AS TEXT is `accentBrass`.
 *
 * Never delete a key here; screens across the app reference them.
 *
 * CONTRAST RULES (WCAG 2 ratios, measured 2026-12-08 against page #F6F0E1,
 * card #FFFDF7, evergreen #1F4D36 — re-run the numbers if you move a value):
 *   • ink on the page 13.1:1; inkSoft 8.2:1; textMuted 4.9:1 (4.5:1 on surfaceSunk).
 *   • Every <hue> and hub `fg` is 4.5:1+ on the page AND under textInverse,
 *     so it is safe as text, as an icon and as a chip fill. olive 8.5:1,
 *     oliveMid 5.3:1 (4.9:1 on surfaceSunk). Exception: `sky` (#4F7A99) is
 *     4.0:1 on the page (4.5:1 on the card) — icons, not small text on cream.
 *   • <hue>Deep on <hue>Soft — 7:1+ (oliveDeep on oliveSoft 11.2:1,
 *     sageDeep on sageSoft 8.3:1).
 *   • sage on the page 3.2:1, gold 4.0:1 — icons, rules and edges only
 *     (WCAG's 3:1 for non-text), never body or caption text.
 *   • textOnAction on sun (gold fill) — 6.4:1. NEVER white on gold (2.3:1).
 *     Gold AS TEXT is `amber` / `accentBrass` (#7A5C22, 5.5:1), never `sun` or `gold`.
 *   • textOnDark / textInverse on oliveGround — 9.5:1; brassOnDark 5.6:1;
 *     textOnDarkSoft 7.1:1. NEVER oliveDeep or ink on evergreen.
 *   • danger carries WHITE on badges and buttons (6.8:1).
 *   • Hairlines on top of oliveGround use `oliveLine`, not `line` / `tan`.
 *
 * Type never carries `fontFamily` AND `fontWeight` in the same style object:
 * a weight on a named face makes iOS synthesise a fake bold and Android fall
 * back to the system font. Pick the face that already has the weight.
 *
 * The widget is Swift and cannot import this file: `cream` (its background),
 * `sun`, `ocean`, `ink`, `inkSoft`, `olive`, `oliveDeep` and `oliveSoft` are
 * mirrored in targets/widget/index.swift (Theme enum) and
 * targets/widget/expo-target.config.js — change those in all three places.
 * The icon, splash and Android adaptive-icon colours live in app.json.
 */

import type { TextStyle } from 'react-native';

export const colors = {
  // ---- brand core (names kept; values are the light roles) ----
  /** The page. Warm cream. */
  cream: '#F6F0E1',
  /** Gold — the thing you tap, as a FILL (the truck's gold on dark). Carries `textOnAction`, never white. Not a text colour: use `accentBrass`. */
  sun: '#C9A55C',
  /** Pale brass tint: a chip or banner fill under ink text. */
  sunLight: '#F3E7C9',
  /** Steel blue: links, back arrows, Pending Install. */
  ocean: '#2D5F86',
  sky: '#4F7A99',
  skySoft: '#E2EBF2',
  /** Hairline. */
  tan: '#E3D9C3',
  /** Body text. Deep green-black. */
  ink: '#1F2A24',
  inkSoft: '#3E4A42',
  /** Pure white: text on danger badges and on the solid dark grounds. */
  white: '#FFFFFF',
  card: '#FFFDF7',
  /** Oxblood red. Text on cream (6:1) and the fill under white for badges. */
  danger: '#9C3B2E',
  /** Leaf green — deliberately yellower than the evergreen brand. */
  success: '#2F6B2C',

  // ---- olive (truck evergreen) core ----
  // Contrast figures are measured against the page (#F6F0E1):
  //   olive       #1F4D36 — 8.5:1, Evergreen, the colour that leads the brand
  //   oliveMid    #4A6B3B — 5.3:1, a dark sage: icons and secondary green
  //   oliveDeep   #123324 — Skyline deep; text on oliveSoft (11.2:1)
  //   oliveSoft   #E2EBDC — tinted chip fill
  //   oliveTint   #EEF2E8 — faintest wash
  //   oliveGround #1F4D36 — the solid evergreen ground under white text
  //   oliveLine   rgba(255,253,247,0.18) — hairline ON TOP of oliveGround
  olive: '#1F4D36',
  oliveMid: '#4A6B3B',
  oliveDeep: '#123324',
  oliveSoft: '#E2EBDC',
  oliveTint: '#EEF2E8',
  oliveLine: 'rgba(255,253,247,0.18)',
  /** The one solid evergreen ground: the Home band, the plaque, the call screen. */
  oliveGround: '#1F4D36',

  // ---- accent ramp ----
  // <name>      the jewel tone — text, icons, edges on cream; fill under textInverse
  // <name>Soft  the pale tinted fill behind it
  // <name>Deep  a darker variant: the text that sits ON <name>Soft
  teal: '#1F6B68',
  tealSoft: '#DCEDEB',
  tealDeep: '#134846',

  indigo: '#3D4A8F',
  indigoSoft: '#E3E6F4',
  indigoDeep: '#283166',

  violet: '#5E4A86',
  violetSoft: '#ECE6F3',
  violetDeep: '#3F315C',

  coral: '#A4492F',
  coralSoft: '#F6E2D9',
  coralDeep: '#6E2F1E',

  rose: '#8E3B5A',
  roseSoft: '#F4E2E8',
  roseDeep: '#5F263C',

  amber: '#7A5C22',
  amberSoft: '#F3E7C9',
  amberDeep: '#553F15',

  lime: '#556B1F',
  limeSoft: '#E9EED7',
  limeDeep: '#39481A',

  mint: '#3A7440',
  mintSoft: '#E1EFDF',
  mintDeep: '#24502A',

  slate: '#4A5A66',
  slateSoft: '#E5E9EC',
  slateDeep: '#2F3B44',

  // ---- surfaces ----
  /** Page background alias. */
  canvas: '#F6F0E1',
  /** Hairline / divider that reads softer than tan on the card. */
  line: '#E6DDC9',

  // ---- semantic aliases ----
  // Same values as the literals above, named for the JOB rather than the hue.
  // New code should use these; old code keeps working untouched.
  /** A raised thing sitting on the page: cards, rows, sheets. */
  surface: '#FFFDF7',
  /** The page itself. */
  surfaceAlt: '#F6F0E1',
  /** A well or input inside a card — a shade darker than the page. */
  surfaceSunk: '#EFE7D3',
  /** Solid evergreen ground for white text: the call screen, Card "olive". */
  surfaceInverse: '#1F4D36',
  /** Body and heading copy. */
  textPrimary: '#1F2A24',
  /** Supporting copy: subtitles, row second lines. */
  textSecondary: '#3E4A42',
  /** The quietest legible text — timestamps, footnotes, disabled labels. */
  textMuted: '#5E6B62',
  /** Anything written on oliveGround / surfaceInverse / a hub ground. */
  textOnDark: '#FFFDF7',
  /** Light text for anything that sits ON a <hue> fill (selected chip, pill, FAB). */
  textInverse: '#FFFDF7',
  /** Muted dark text on a LIGHT panel (the sign-in inputs over the art). */
  textInverseMuted: '#5E6B62',
  /** Dark text on the brass action pill. Never white there. */
  textOnAction: '#1F2A24',
  /** Default hairline between rows. */
  border: '#E6DDC9',
  /** Visible outline: input rings, secondary buttons, card edges. */
  borderStrong: '#CFC2A5',
  /** The brand's lead color — truck Evergreen. Icons, eyebrows, headers, Complete. */
  accentPrimary: '#1F4D36',
  /** The thing you tap. Gold, and it always carries `textOnAction`. */
  accentAction: '#C9A55C',
  /** Links and back arrows stay ocean, the way the app already reads. */
  accentLink: '#2D5F86',
  /** Tinted ground for a destructive card or an error row. */
  dangerSoft: '#F6E3DE',

  // ---- added 2026-12-07 (light overhaul) ----
  /** Gold AS TEXT or an icon on cream / card (5.5:1). `sun` is the fill, `gold` the decoration. */
  accentBrass: '#7A5C22',
  /** Quieter text ON evergreen (oliveGround / surfaceInverse): 7.1:1. */
  textOnDarkSoft: '#D3E0CF',
  /** The gold accent ON evergreen — eyebrows, chevrons, icons (5.6:1). */
  brassOnDark: '#E0C27E',
  /** Pale tinted fill for a success banner or chip. */
  successSoft: '#E1EFDF',

  // ---- added 2026-12-08 (truck-wrap palette) ----
  /** Sage stripe. DECORATION ONLY — stripes, rules, edges, icons (3.2:1 on the page). Never small text, never under textInverse. */
  sage: '#6E8F58',
  /** Pale sage fill for a chip or banner; put `sageDeep` text on it. */
  sageSoft: '#E6ECDC',
  /** Dark sage: text on sageSoft (8.3:1) or on the page. */
  sageDeep: '#34482A',
  /** Antique gold — the truck accent: rules, edges, icons on cream (4.0:1). Not small text (use `accentBrass`); never a fill under white. */
  gold: '#94702C',

  // ---- hub colours ----
  // One jewel tone per Home hub, on the hub tile, its icon, the colour edge
  // around the tile and the section eyebrow. `Soft` is the pale icon square,
  // `Deep` the text on that square, `Ground` the solid fill under white text,
  // `Bright` the lighter tone that reads ON evergreen (the Home band stripe).
  /** CRM — customers, leads, email, phone, sales. Oxblood rose. */
  hubCrm: '#8C3B47',
  hubCrmSoft: '#F5E3E4',
  hubCrmDeep: '#5E2530',
  hubCrmGround: '#6E2A36',
  hubCrmBright: '#E7A3AC',
  /** Pipeline — the job board. Navy. */
  hubPipeline: '#2B4C74',
  hubPipelineSoft: '#E2E9F2',
  hubPipelineDeep: '#1C3352',
  hubPipelineGround: '#1F3A5A',
  hubPipelineBright: '#9DBBDD',
  /** Operations — calendar and schedule. Brass. */
  hubOperations: '#7A5C22',
  hubOperationsSoft: '#F3E7C9',
  hubOperationsDeep: '#553F15',
  hubOperationsGround: '#5E4517',
  hubOperationsBright: '#E0C27E',
  /** Human Resources — hours, paystubs, time off, cards, employees. Olive. */
  hubHr: '#556B1F',
  hubHrSoft: '#E9EED7',
  hubHrDeep: '#39481A',
  hubHrGround: '#3E5016',
  hubHrBright: '#C3D58E',
  /** Systems Management — financials, security, monitoring, receipts. Teal. */
  hubSystems: '#1D6670',
  hubSystemsSoft: '#DDEDEE',
  hubSystemsDeep: '#124750',
  hubSystemsGround: '#154D55',
  hubSystemsBright: '#8FD0D6',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radii = {
  sm: 10,
  md: 16,
  lg: 24,
  pill: 999,
} as const;

/**
 * Shadows are a warm green-black at LOW opacity — on cream a black shadow at
 * the dark palette's 0.3–0.5 reads as dirt. Cards also carry a `line` border
 * in most places, so the shadow only has to suggest lift.
 */
export const shadows = {
  /**
   * Barely there — a hairline lift for a row, chip or inset panel that needs
   * to separate from the page without reading as a card.
   */
  subtle: {
    shadowColor: '#2A2414',
    shadowOpacity: 0.06,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  card: {
    shadowColor: '#2A2414',
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 2,
  },
  /** Lifted surface for headline cards (totals, clock). */
  raised: {
    shadowColor: '#2A2414',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 5,
  },
  /**
   * The one surface allowed to float: the Home clock card overlapping the
   * header. Deliberately heavier than `raised` — use it once per screen.
   */
  hero: {
    shadowColor: '#2A2414',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 9,
  },
} as const;

/** The five Home hubs, in Home order. */
export type HubKey = 'crm' | 'pipeline' | 'operations' | 'hr' | 'systems';

/**
 * fg = icon / edge / eyebrow / text on cream (the jewel tone), bg = the pale
 * icon square, deep = text on that square, ground = the solid fill under
 * WHITE text. `textInverse` (light) or white both read on `fg`.
 */
export const hubColors: Record<HubKey, { fg: string; bg: string; deep: string; ground: string }> = {
  crm: { fg: colors.hubCrm, bg: colors.hubCrmSoft, deep: colors.hubCrmDeep, ground: colors.hubCrmGround },
  pipeline: {
    fg: colors.hubPipeline,
    bg: colors.hubPipelineSoft,
    deep: colors.hubPipelineDeep,
    ground: colors.hubPipelineGround,
  },
  operations: {
    fg: colors.hubOperations,
    bg: colors.hubOperationsSoft,
    deep: colors.hubOperationsDeep,
    ground: colors.hubOperationsGround,
  },
  hr: { fg: colors.hubHr, bg: colors.hubHrSoft, deep: colors.hubHrDeep, ground: colors.hubHrGround },
  systems: {
    fg: colors.hubSystems,
    bg: colors.hubSystemsSoft,
    deep: colors.hubSystemsDeep,
    ground: colors.hubSystemsGround,
  },
};

/**
 * The CRM workspace's palette (2026-12-28, Devon: "use the DC Solar branded
 * coloring"). Evergreen leads, gold is what you tap or have selected, cream is
 * the page, sage and brass are the supporting tints. Same shape as a
 * `hubColors` entry, so workspace components take it in place of
 * `hubColors.crm` (the oxblood tile colour, which stays on the Home hub).
 */
export const crmBrand = {
  /** Evergreen: icons, links, the selected edge, a filled chip under white. */
  fg: colors.olive,
  /** Pale green fill; put `deep` text on it. */
  bg: colors.oliveSoft,
  /** Skyline: text on `bg`, and the darkest ground. */
  deep: colors.oliveDeep,
  ground: colors.oliveGround,
} as const;

/** Brand-only avatar tints for the workspace (initials on a pale fill). */
export const brandCycle = [
  { fg: colors.olive, bg: colors.oliveSoft },
  { fg: colors.amberDeep, bg: colors.sunLight },
  { fg: colors.sageDeep, bg: colors.sageSoft },
  { fg: colors.oliveDeep, bg: '#D3E0CF' },
  { fg: colors.accentBrass, bg: colors.surfaceSunk },
] as const;

/** A lead's form (2026-12-28, Devon): the question in black, their answer in green. */
export const intakeColors = { question: '#111111', answer: colors.success } as const;

/**
 * Ordered accent set for anything that needs "the next distinct color" —
 * stat tiles, ticker items, chart-ish rows. Cycle with index % length.
 */
export const accentCycle = [
  { fg: colors.ocean, bg: colors.skySoft },
  { fg: colors.teal, bg: colors.tealSoft },
  { fg: colors.indigo, bg: colors.indigoSoft },
  { fg: colors.violet, bg: colors.violetSoft },
  { fg: colors.coral, bg: colors.coralSoft },
  { fg: colors.amber, bg: colors.amberSoft },
  { fg: colors.lime, bg: colors.limeSoft },
  { fg: colors.rose, bg: colors.roseSoft },
] as const;

/**
 * Cartoon-property art palettes (consumed by components/PropertyArt.tsx).
 * Each entry is one coherent "house look"; the component picks one
 * deterministically from the job id so a property always draws the same.
 * The art stays daylight — it sits under a light readability scrim.
 */
export const artPalettes = [
  { sky: '#CDE8F7', siding: '#DCE3EA', trim: '#FFFFFF', roof: '#8C99A6', brick: '#C08A72' },
  { sky: '#D8ECFA', siding: '#E7DCCB', trim: '#FFFFFF', roof: '#7E7367', brick: '#B87F63' },
  { sky: '#C8E6F3', siding: '#CFE0D6', trim: '#FDFDFB', roof: '#6F7F76', brick: '#AD7B66' },
  { sky: '#DCEAF8', siding: '#EBD9D2', trim: '#FFFFFF', roof: '#96786C', brick: '#A9705B' },
  { sky: '#CFE9F5', siding: '#D4D9E6', trim: '#FFFFFF', roof: '#77809B', brick: '#B58472' },
  { sky: '#E0EEF9', siding: '#F0E4D4', trim: '#FFFFFF', roof: '#A08A72', brick: '#BE8A6E' },
] as const;

/** Greens used for lawn/foliage in the property art, light → deep. */
export const artGreens = ['#CFE9B4', '#BEE0A0', '#A9D389', '#8FC46E', '#6FA855'] as const;

export type JobStatus = 'active' | 'completed' | 'on_hold';

export const statusColors: Record<JobStatus, { bg: string; text: string; label: string }> = {
  active: { bg: colors.skySoft, text: colors.ocean, label: 'Active' },
  completed: { bg: colors.tan, text: colors.inkSoft, label: 'Completed' },
  on_hold: { bg: colors.sunLight, text: colors.ink, label: 'On hold' },
};

/**
 * Gradient stop lists for `expo-linear-gradient` (and `components/ui`'s
 * `GradientSurface`, which is the nicer way to reach them).
 *
 * Each is a readonly tuple so it drops straight into LinearGradient's
 * `colors` prop, which wants at least two stops. Direction is the caller's
 * business — every one of these is authored to read top-to-bottom or
 * left-to-right without changing meaning.
 *
 * Contrast, so nobody has to guess:
 *   olive / oliveSky   → textOnDark / white text (evergreen grounds).
 *   ink / cream        → ink text (light lifted surfaces).
 *   sunrise            → textOnAction ONLY (it is the gold pill).
 *   ocean              → textInverse ONLY (steel blue fill, light text).
 *   shimmer / scrimDown → overlays, not text grounds.
 */
export const gradients = {
  /** The evergreen header. Settles from a lifted green into the ground. */
  olive: ['#2A5940', '#1F4D36', '#18402D'],
  /** Evergreen ground drifting into the pipeline navy — a hero surface. */
  oliveSky: ['#18402D', '#1F4D36', '#1F3A5A'],
  /** Warm call-to-action fill: pale gold into the pill gold. */
  sunrise: ['#D8BA78', '#C9A55C'],
  /** Steel blue. Water-cool counterweight to the brass ramp. */
  ocean: ['#3A6D94', '#2D5F86'],
  /** Almost-flat page wash. Use to fake depth cheaply. */
  cream: ['#F6F0E1', '#F1E8D3'],
  /** Neutral lifted surface when evergreen would be too loud. */
  ink: ['#FFFDF7', '#F3ECDB'],
  /** Skeleton sweep: transparent → highlight → transparent. */
  shimmer: ['rgba(255,253,247,0)', 'rgba(255,253,247,0.75)', 'rgba(255,253,247,0)'],
  /** Bottom-of-photo scrim so caption text stays readable over any image. */
  scrimDown: ['rgba(0,0,0,0)', 'rgba(0,0,0,0.66)'],
} as const satisfies Record<string, readonly [string, string, ...string[]]>;

export type GradientKey = keyof typeof gradients;

/**
 * The six loaded faces. Sora (the dcsolarkc.com headline face) carries
 * headings; Inter carries everything a person actually reads.
 *
 * These strings are the keys the root `_layout.tsx` registers with
 * `useFonts` — change one here and you must change it there.
 *
 * NEVER pair one of these with `fontWeight`. The weight is baked into the
 * face; adding `fontWeight: '700'` on top makes iOS synthesise a smeared
 * fake-bold and Android drop back to the system font. That is also why there
 * is no `fontWeight` anywhere in `typography` below.
 */
export const fonts = {
  /** Sora 700 — section and card headings. */
  heading: 'Sora_700Bold',
  /** Sora 800 — page titles and the big numbers people look for. */
  display: 'Sora_800ExtraBold',
  /** Inter 400 — body copy. */
  body: 'Inter_400Regular',
  /** Inter 500 — captions, metadata. */
  medium: 'Inter_500Medium',
  /** Inter 600 — emphasised body, row titles. */
  semibold: 'Inter_600SemiBold',
  /** Inter 700 — buttons, eyebrow labels, numerics. */
  bold: 'Inter_700Bold',
} as const;

export type TypographyVariant =
  | 'display'
  | 'title'
  | 'heading'
  | 'section'
  | 'body'
  | 'bodyStrong'
  | 'caption'
  | 'numeric'
  | 'button';

/**
 * The whole type scale. Screens never reach for a font size directly — they
 * use `<AppText variant="…">` from `components/ui`, which looks the variant
 * up here. That is the only reason the app can change its type in one edit.
 *
 * There is deliberately NO global default font: RN has no cascade, so a
 * "default" would silently miss every `<Text>` that isn't an `AppText` and
 * we'd end up with two typefaces on the same screen and no way to see which.
 */
export const typography: Record<TypographyVariant, TextStyle> = {
  /** Page title on Home and any hero surface. One per screen. */
  display: { fontFamily: fonts.display, fontSize: 30, lineHeight: 36, letterSpacing: -0.4 },
  /** Screen title where a display would shout. */
  title: { fontFamily: fonts.display, fontSize: 24, lineHeight: 30, letterSpacing: -0.3 },
  /** Card and group heading. */
  heading: { fontFamily: fonts.heading, fontSize: 17, lineHeight: 23, letterSpacing: -0.1 },
  /** The small uppercase eyebrow above a group of rows. */
  section: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  /** Default. Everything a person reads a sentence of. */
  body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21 },
  /** Body weight-up: row titles, an answer to a label. */
  bodyStrong: { fontFamily: fonts.semibold, fontSize: 15, lineHeight: 21 },
  /** Metadata, timestamps, helper text. */
  caption: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16 },
  /**
   * Money, hours, counts. `tabular-nums` is the point: without it a counting
   * number visibly jitters as digit widths change mid-animation.
   */
  numeric: {
    fontFamily: fonts.bold,
    fontSize: 22,
    lineHeight: 27,
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.2,
  },
  /** Button labels. */
  button: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 20, letterSpacing: 0.2 },
};
