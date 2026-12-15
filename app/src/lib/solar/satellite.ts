/**
 * A still satellite picture of the site with the design drawn over it
 * (2026-12-14), for the proposal cover and PDF. Esri World Imagery's
 * `export` endpoint (keyless, the same source as the Lead map and
 * RecordMiniMap) renders a Web Mercator box; asking for the box in EPSG:3857
 * makes the picture linear in mercator metres, so an SVG laid over it lines
 * up exactly.
 */
import { type LatLng } from '@/lib/solar/types';

const ESRI_EXPORT = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export';
const R = 6378137;

export function mercator([lat, lng]: LatLng): { x: number; y: number } {
  const clamped = Math.max(-85, Math.min(85, lat));
  return {
    x: (R * lng * Math.PI) / 180,
    y: R * Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)),
  };
}

export interface SatelliteFrame {
  url: string;
  width: number;
  height: number;
  /** lat/lng → pixel in the picture. */
  project: (p: LatLng) => { x: number; y: number };
}

/**
 * Frame `points` (or a point and a radius) in a width × height picture with
 * a margin. Returns null with nothing to frame.
 */
export function satelliteFrame(params: {
  points: LatLng[];
  center?: LatLng | null;
  width?: number;
  height?: number;
  /** Minimum span in metres (a lone point still shows its block). */
  minSpanM?: number;
  pad?: number;
}): SatelliteFrame | null {
  const width = params.width ?? 1200;
  const height = params.height ?? 700;
  const pts = params.points.length ? params.points : params.center ? [params.center] : [];
  if (!pts.length) return null;
  const merc = pts.map(mercator);
  let minX = Math.min(...merc.map((p) => p.x));
  let maxX = Math.max(...merc.map((p) => p.x));
  let minY = Math.min(...merc.map((p) => p.y));
  let maxY = Math.max(...merc.map((p) => p.y));
  // Mercator metres are stretched by 1/cos(lat); scale the minimum span to match.
  const lat = pts[0][0];
  const stretch = 1 / Math.cos((lat * Math.PI) / 180);
  const minSpan = (params.minSpanM ?? 60) * stretch;
  const pad = params.pad ?? 0.18;
  let cx = (minX + maxX) / 2;
  let cy = (minY + maxY) / 2;
  let spanX = Math.max(maxX - minX, minSpan) * (1 + pad * 2);
  let spanY = Math.max(maxY - minY, minSpan) * (1 + pad * 2);
  const aspect = width / height;
  if (spanX / spanY < aspect) spanX = spanY * aspect;
  else spanY = spanX / aspect;
  minX = cx - spanX / 2;
  maxX = cx + spanX / 2;
  minY = cy - spanY / 2;
  maxY = cy + spanY / 2;
  cx = 0;
  cy = 0;
  const bbox = [minX, minY, maxX, maxY].map((v) => v.toFixed(2)).join(',');
  const url = `${ESRI_EXPORT}?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${width},${height}&format=jpg&f=image`;
  return {
    url,
    width,
    height,
    project: (p) => {
      const m = mercator(p);
      return { x: ((m.x - minX) / (maxX - minX)) * width, y: ((maxY - m.y) / (maxY - minY)) * height };
    },
  };
}

/** SVG `points` attribute for a ring. */
export function svgPoints(frame: SatelliteFrame, ring: readonly LatLng[]): string {
  return ring
    .map((p) => {
      const q = frame.project(p);
      return `${q.x.toFixed(1)},${q.y.toFixed(1)}`;
    })
    .join(' ');
}
