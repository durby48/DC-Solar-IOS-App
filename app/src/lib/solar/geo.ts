/**
 * Small-area geometry for roof drawings (2026-12-14). Pure TS.
 *
 * A roof is tens of metres across, so an EQUIRECTANGULAR projection around a
 * local origin (the polygon's vertex average) is accurate to millimetres:
 *   x = Δlng · cos(lat0) · R,   y = Δlat · R   (radians; x east, y north).
 */
import { type LatLng } from '@/lib/solar/types';

export interface XY {
  x: number;
  y: number;
}

const R = 6371008.8;
const RAD = Math.PI / 180;

/** Vertex average — the local origin (not the area centroid; it only needs to be nearby). */
export function centroid(polygon: readonly LatLng[]): LatLng {
  if (!polygon.length) return [0, 0];
  let lat = 0;
  let lng = 0;
  for (const [a, b] of polygon) {
    lat += a;
    lng += b;
  }
  return [lat / polygon.length, lng / polygon.length];
}

export function toLocal(origin: LatLng, p: LatLng): XY {
  return {
    x: (p[1] - origin[1]) * RAD * Math.cos(origin[0] * RAD) * R,
    y: (p[0] - origin[0]) * RAD * R,
  };
}

export function toLatLng(origin: LatLng, p: XY): LatLng {
  return [origin[0] + p.y / R / RAD, origin[1] + p.x / (R * Math.cos(origin[0] * RAD)) / RAD];
}

export function polygonToLocal(origin: LatLng, polygon: readonly LatLng[]): XY[] {
  return polygon.map((p) => toLocal(origin, p));
}

/** Shoelace; positive = counter-clockwise (x east, y north). */
export function signedArea(points: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** Plan area of a lat/lng polygon, m². */
export function polygonAreaM2(polygon: readonly LatLng[]): number {
  if (polygon.length < 3) return 0;
  return Math.abs(signedArea(polygonToLocal(centroid(polygon), polygon)));
}

export function distance(a: XY, b: XY): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Ray casting; points exactly on an edge may go either way. */
export function pointInPolygon(p: XY, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Drop repeated / collinear vertices (they break the inset). */
export function cleanPolygon(points: readonly XY[], eps = 0.01): XY[] {
  let pts = points.filter((p, i) => distance(p, points[(i + 1) % points.length]) > eps);
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < eps * Math.max(distance(a, b), distance(b, c), 1)) {
        pts = pts.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

function lineIntersect(p1: XY, d1: XY, p2: XY, d2: XY): XY | null {
  const den = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / den;
  return { x: p1.x + t * d1.x, y: p1.y + t * d1.y };
}

/**
 * Shrink a polygon by `d` metres: every edge moves inward, neighbours are
 * re-intersected. Exact for convex roofs, good for near-rectangular L-shapes;
 * returns [] when the setback swallows the roof (area flips or collapses).
 */
export function insetPolygon(points: readonly XY[], d: number): XY[] {
  const pts = cleanPolygon(points);
  if (pts.length < 3) return [];
  if (d <= 0) return pts.slice();
  const ccw = signedArea(pts) > 0;
  const n = pts.length;
  const lines = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const len = distance(a, b) || 1;
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    // Interior is on the left of each edge for a CCW ring.
    const normal = ccw ? { x: -dir.y, y: dir.x } : { x: dir.y, y: -dir.x };
    return { p: { x: a.x + normal.x * d, y: a.y + normal.y * d }, dir };
  });
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const prev = lines[(i - 1 + n) % n];
    const cur = lines[i];
    const hit = lineIntersect(prev.p, prev.dir, cur.p, cur.dir);
    out.push(hit ?? cur.p);
  }
  const before = signedArea(pts);
  const after = signedArea(out);
  if (Math.sign(after) !== Math.sign(before) || Math.abs(after) < 0.25) return [];
  // A spike from a very sharp corner: clip anything that left the original.
  if (out.some((p) => !pointInPolygon(p, pts))) {
    const kept = out.filter((p) => pointInPolygon(p, pts));
    return kept.length >= 3 ? kept : [];
  }
  return out;
}

/** Angle (radians, from +x / east, counter-clockwise) of the polygon's longest edge. */
export function longestEdgeAngle(points: readonly XY[]): number {
  let best = 0;
  let angle = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = distance(a, b);
    if (len > best) {
      best = len;
      angle = Math.atan2(b.y - a.y, b.x - a.x);
    }
  }
  return angle;
}

export function rotate(p: XY, angle: number): XY {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** Compass azimuth (deg clockwise from north) → unit vector in x-east / y-north. */
export function azimuthVector(azimuthDeg: number): XY {
  return { x: Math.sin(azimuthDeg * RAD), y: Math.cos(azimuthDeg * RAD) };
}

/** Unit vector → compass azimuth 0..360. */
export function vectorAzimuth(v: XY): number {
  const a = Math.atan2(v.x, v.y) / RAD;
  return ((a % 360) + 360) % 360;
}

/** Smallest angle between two compass bearings, 0..180. */
export function azimuthDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Rectangle (plan view) around a centre: `along` across the facing, `depth` along it. */
export function rectangleAround(center: XY, facingAzimuth: number, along: number, depth: number): XY[] {
  const v = azimuthVector(facingAzimuth);
  const u = { x: v.y, y: -v.x };
  const hu = along / 2;
  const hv = depth / 2;
  return [
    { x: center.x - u.x * hu - v.x * hv, y: center.y - u.y * hu - v.y * hv },
    { x: center.x + u.x * hu - v.x * hv, y: center.y + u.y * hu - v.y * hv },
    { x: center.x + u.x * hu + v.x * hv, y: center.y + u.y * hu + v.y * hv },
    { x: center.x - u.x * hu + v.x * hv, y: center.y - u.y * hu + v.y * hv },
  ];
}

/** Bounding box of lat/lng points. */
export function boundsOf(points: readonly LatLng[]): { south: number; west: number; north: number; east: number } | null {
  if (!points.length) return null;
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lat, lng] of points) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lng);
    east = Math.max(east, lng);
  }
  return { south, west, north, east };
}

export const M2_TO_FT2 = 10.7639;
