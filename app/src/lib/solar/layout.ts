/**
 * Auto-fill modules into a roof outline (2026-12-14). Pure TS.
 *
 * GRID. The grid is squared to the roof's LONGEST EDGE (ballast racks follow
 * the building, not true south). Of the four directions that grid offers, the
 * one closest to the wanted azimuth becomes the facing; rows run across it.
 * `effective_azimuth` reports the facing actually used so production can be
 * modelled with it.
 *
 * ROWS. South rows: one module deep per row, rows `pitch` apart. East-west:
 * two modules back to back per "row" (one faces each way), pairs `pitch`
 * apart. Rows are centred in the usable depth, modules centred along each
 * row's usable stretch, and a module is kept only when its whole footprint is
 * inside the roof after the setback.
 *
 * PITCH. Explicit; else the racking's fixed row gap (RM10 EVO 330 mm, so
 * ≈ 1.447 m with landscape modules at 10°); else the winter-solstice no-shade rule: the shadow the row
 * casts, projected onto the row normal, at solar 9 am, noon and 3 pm on
 * Dec 21, worst case, plus the row's own footprint. For east-west, the pair's
 * footprint plus a 0.3 m walk gap.
 */
import {
  azimuthDiff,
  azimuthVector,
  centroid,
  insetPolygon,
  longestEdgeAngle,
  pointInPolygon,
  polygonAreaM2,
  polygonToLocal,
  rectangleAround,
  signedArea,
  toLatLng,
  toLocal,
  vectorAzimuth,
  type XY,
} from '@/lib/solar/geo';
import { type ArrayOrientation, type LatLng, type ModulePlacement, type RoofArea } from '@/lib/solar/types';

const RAD = Math.PI / 180;
const DECLINATION_DEC21 = -23.44;
export const EAST_WEST_WALK_GAP_M = 0.3;
/** Default module (Jinko Tiger Neo 54-cell) when the catalogue has no dims. */
export const DEFAULT_MODULE_MM = { length_mm: 1762, width_mm: 1134 };

export interface ModuleDims {
  length_mm: number;
  width_mm: number;
}

export interface LayoutInput {
  polygon: LatLng[];
  setback_m: number;
  module: ModuleDims;
  portrait: boolean;
  tilt: number;
  orientation: ArrayOrientation;
  /** South rows: wanted facing. East-west: the east face (≈ 90). */
  azimuth: number;
  row_pitch_m: number | null;
  /** The racking's fixed gap between rows (RM10 EVO: 0.33 m); used when no pitch is typed. */
  row_gap_m?: number | null;
  module_gap_m: number;
}

export interface LayoutResult {
  placements: ModulePlacement[];
  /** One lat/lng ring per module, for drawing. */
  rects: LatLng[][];
  count: number;
  effective_azimuth: number;
  row_pitch_m: number;
  footprint: { along_m: number; depth_m: number };
  roof_area_m2: number;
  usable_area_m2: number;
  /** The outline after the setback. */
  inset: LatLng[];
  rows: number;
}

/** Sun altitude and azimuth (deg) for a latitude, declination and hour angle (deg, + = afternoon). */
export function sunPosition(latDeg: number, declDeg: number, hourAngleDeg: number): { altitude: number; azimuth: number } {
  const phi = latDeg * RAD;
  const dec = declDeg * RAD;
  const h = hourAngleDeg * RAD;
  const sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const cosAz = (Math.sin(dec) - Math.sin(alt) * Math.sin(phi)) / (Math.cos(alt) * Math.cos(phi) || 1e-9);
  let az = Math.acos(Math.max(-1, Math.min(1, cosAz))) / RAD;
  if (hourAngleDeg > 0) az = 360 - az;
  return { altitude: alt / RAD, azimuth: az };
}

/**
 * Inter-row gap (m) so a row of slope length `slopeM` at `tilt` does not
 * shade the next between solar 9 am and 3 pm on the winter solstice.
 */
export function noShadeGap(slopeM: number, tiltDeg: number, latDeg: number, facingAzimuth: number): number {
  const h = slopeM * Math.sin(tiltDeg * RAD);
  if (h <= 0) return 0;
  let worst = 0;
  for (const hour of [-45, -30, 0, 30, 45]) {
    const sun = sunPosition(latDeg, DECLINATION_DEC21 * Math.sign(latDeg || 1), hour);
    if (sun.altitude <= 3) continue;
    const proj = Math.cos((sun.azimuth - facingAzimuth) * RAD);
    if (proj <= 0) continue;
    worst = Math.max(worst, (h / Math.tan(sun.altitude * RAD)) * proj);
  }
  return worst;
}

/** Plan dimensions of one module: `along` the row, `depth` across it, and its slope length. */
export function moduleFootprint(module: ModuleDims, portrait: boolean, tiltDeg: number): { along: number; depth: number; slope: number } {
  const long = Math.max(module.length_mm, module.width_mm) / 1000;
  const short = Math.min(module.length_mm, module.width_mm) / 1000;
  const slope = portrait ? long : short;
  const along = portrait ? short : long;
  return { along, depth: slope * Math.cos(tiltDeg * RAD), slope };
}

/** Pitch the layout will use. */
export function resolveRowPitch(
  input: Pick<LayoutInput, 'module' | 'portrait' | 'tilt' | 'orientation' | 'row_pitch_m' | 'row_gap_m'>,
  latDeg: number,
  facingAzimuth: number,
): number {
  const fp = moduleFootprint(input.module, input.portrait, input.tilt);
  if (input.row_pitch_m && input.row_pitch_m > 0) return input.row_pitch_m;
  if (input.orientation === 'east_west') return fp.depth * 2 + (input.row_gap_m != null && input.row_gap_m >= 0 ? input.row_gap_m : EAST_WEST_WALK_GAP_M);
  // A racking with a fixed row spacing (the rack sets it, not the sun).
  if (input.row_gap_m != null && input.row_gap_m >= 0) return fp.depth + input.row_gap_m;
  return fp.depth + noShadeGap(fp.slope, input.tilt, latDeg, facingAzimuth);
}

/** Sorted u-intervals where the horizontal line v = c is inside the polygon (given in u,v). */
function intervalsAt(poly: readonly XY[], c: number): [number, number][] {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a.y > c !== b.y > c) xs.push(a.x + ((c - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
  xs.sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
  return out;
}

function intersectIntervals(a: [number, number][], b: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [s1, e1] of a) {
    for (const [s2, e2] of b) {
      const s = Math.max(s1, s2);
      const e = Math.min(e1, e2);
      if (e > s) out.push([s, e]);
    }
  }
  return out.sort((p, q) => p[0] - q[0]);
}

/** The grid direction (of the four along the longest edge) closest to `wanted`. */
export function gridFacing(localPoly: readonly XY[], wanted: number): number {
  const theta = longestEdgeAngle(localPoly);
  let best = wanted;
  let bestDiff = Infinity;
  for (let k = 0; k < 4; k++) {
    const ang = theta + (k * Math.PI) / 2;
    const az = vectorAzimuth({ x: Math.cos(ang), y: Math.sin(ang) });
    const d = azimuthDiff(az, wanted);
    if (d < bestDiff) {
      bestDiff = d;
      best = az;
    }
  }
  return Math.round(best * 10) / 10;
}

export function autoLayout(input: LayoutInput): LayoutResult {
  const empty = (eff: number, pitch: number, fp: { along: number; depth: number }, roof: number): LayoutResult => ({
    placements: [],
    rects: [],
    count: 0,
    effective_azimuth: eff,
    row_pitch_m: pitch,
    footprint: { along_m: fp.along, depth_m: fp.depth },
    roof_area_m2: roof,
    usable_area_m2: 0,
    inset: [],
    rows: 0,
  });

  const fp = moduleFootprint(input.module, input.portrait, input.tilt);
  const roofArea = polygonAreaM2(input.polygon);
  if (input.polygon.length < 3) return empty(input.azimuth, 0, fp, roofArea);

  const origin = centroid(input.polygon);
  const local = polygonToLocal(origin, input.polygon);
  const facing = gridFacing(local, input.azimuth);
  const pitch = resolveRowPitch(input, origin[0], facing);
  const inset = insetPolygon(local, Math.max(0, input.setback_m));
  if (inset.length < 3) return empty(facing, pitch, fp, roofArea);

  // u = along the rows, v = the facing direction.
  const f = azimuthVector(facing);
  const uAxis = { x: f.y, y: -f.x };
  const toUV = (p: XY): XY => ({ x: p.x * uAxis.x + p.y * uAxis.y, y: p.x * f.x + p.y * f.y });
  const fromUV = (q: XY): XY => ({ x: q.x * uAxis.x + q.y * f.x, y: q.x * uAxis.y + q.y * f.y });
  const uv = inset.map(toUV);

  let vmin = Infinity;
  let vmax = -Infinity;
  for (const p of uv) {
    vmin = Math.min(vmin, p.y);
    vmax = Math.max(vmax, p.y);
  }
  const eastWest = input.orientation === 'east_west';
  const unitDepth = eastWest ? fp.depth * 2 : fp.depth;
  const height = vmax - vmin;
  const placements: ModulePlacement[] = [];
  const rects: LatLng[][] = [];
  if (height + 1e-6 < unitDepth || pitch <= 0) {
    return { ...empty(facing, pitch, fp, roofArea), inset: inset.map((p) => toLatLng(origin, p)), usable_area_m2: Math.abs(signedArea(inset)) };
  }

  const rowsN = Math.floor((height - unitDepth) / pitch + 1e-9) + 1;
  const offset = (height - ((rowsN - 1) * pitch + unitDepth)) / 2;
  const gap = Math.max(0, input.module_gap_m);
  const eps = 0.002;
  let rowsUsed = 0;

  for (let r = 0; r < rowsN; r++) {
    const v0 = vmin + offset + r * pitch;
    const v1 = v0 + unitDepth;
    const spans = intersectIntervals(
      intersectIntervals(intervalsAt(uv, v0 + eps), intervalsAt(uv, v1 - eps)),
      intervalsAt(uv, (v0 + v1) / 2),
    );
    let placedInRow = 0;
    for (const [s, e] of spans) {
      const len = e - s;
      const k = Math.floor((len + gap + 1e-9) / (fp.along + gap));
      if (k <= 0) continue;
      const used = k * fp.along + (k - 1) * gap;
      const start = s + (len - used) / 2;
      for (let i = 0; i < k; i++) {
        const uc = start + i * (fp.along + gap) + fp.along / 2;
        const halves = eastWest
          ? [
              { vc: v0 + fp.depth / 2, az: (facing + 180) % 360 },
              { vc: v0 + fp.depth * 1.5, az: facing },
            ]
          : [{ vc: v0 + fp.depth / 2, az: facing }];
        for (const h of halves) {
          const centerXY = fromUV({ x: uc, y: h.vc });
          const corners = rectangleAround(centerXY, h.az, fp.along - 0.002, fp.depth - 0.002);
          if (!corners.every((c) => pointInPolygon(c, inset))) continue;
          const ll = toLatLng(origin, centerXY);
          placements.push({ lat: ll[0], lng: ll[1], rotation: h.az });
          rects.push(rectangleAround(centerXY, h.az, fp.along, fp.depth).map((c) => toLatLng(origin, c)));
          placedInRow++;
        }
      }
    }
    if (placedInRow) rowsUsed++;
  }

  return {
    placements,
    rects,
    count: placements.length,
    effective_azimuth: facing,
    row_pitch_m: Math.round(pitch * 1000) / 1000,
    footprint: { along_m: fp.along, depth_m: fp.depth },
    roof_area_m2: roofArea,
    usable_area_m2: Math.abs(signedArea(inset)),
    inset: inset.map((p) => toLatLng(origin, p)),
    rows: rowsUsed,
  };
}

/** Redraw stored placements as lat/lng rectangles. */
export function placementRects(area: Pick<RoofArea, 'modules' | 'footprint'>, fallback?: { along_m: number; depth_m: number }): LatLng[][] {
  const fp = area.footprint ?? fallback;
  if (!fp || !area.modules?.length) return [];
  return area.modules.map((m) => {
    const origin: LatLng = [m.lat, m.lng];
    return rectangleAround({ x: 0, y: 0 }, m.rotation, fp.along_m, fp.depth_m).map((c) => toLatLng(origin, c));
  });
}

/** Modules this area contributes: a typed override wins over the auto-fill. */
export function areaModuleCount(area: Pick<RoofArea, 'count_override' | 'module_count'>): number {
  if (area.count_override != null && area.count_override >= 0) return Math.round(area.count_override);
  return area.module_count || 0;
}

/** Run the auto-fill on an area and return the updated area. */
export function fillArea(
  area: RoofArea,
  module: ModuleDims,
  opts: { row_gap_m?: number | null } = {},
): { area: RoofArea; result: LayoutResult } {
  const result = autoLayout({
    polygon: area.polygon,
    setback_m: area.setback_m,
    module,
    portrait: area.portrait,
    tilt: area.tilt,
    orientation: area.orientation,
    azimuth: area.azimuth,
    row_pitch_m: area.row_pitch_m,
    row_gap_m: opts.row_gap_m ?? null,
    module_gap_m: area.module_gap_m,
  });
  return {
    result,
    area: {
      ...area,
      modules: result.placements.map((p) => ({
        lat: Math.round(p.lat * 1e8) / 1e8,
        lng: Math.round(p.lng * 1e8) / 1e8,
        rotation: p.rotation,
      })),
      footprint: { along_m: round3(result.footprint.along_m), depth_m: round3(result.footprint.depth_m) },
      module_count: result.count,
      effective_azimuth: result.effective_azimuth,
      used_row_pitch_m: result.row_pitch_m,
    },
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Local helper re-exported for tests: distance of a lat/lng from an origin, metres. */
export function metresBetween(a: LatLng, b: LatLng): number {
  const p = toLocal(a, b);
  return Math.hypot(p.x, p.y);
}
