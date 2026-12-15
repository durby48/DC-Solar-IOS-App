import type * as Leaflet from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { distance, toLocal } from '@/lib/solar/geo';
import { placementRects } from '@/lib/solar/layout';
import { type LatLng } from '@/lib/solar/types';

import { type SolarDesignMapProps } from './SolarDesignMap.types';

/**
 * The roof drawing map on the WEB (2026-12-14): Esri World Imagery (the Lead
 * map's satellite source) in Leaflet, the same browser-only dynamic import as
 * components/map/LeadMapView.web.tsx (Leaflet touches `window`, and the web
 * build pre-renders on the server).
 *
 *   Draw    — while the screen is drawing, every map click is a vertex
 *             (`onMapClick`); the screen owns the draft and closes it.
 *   Edit    — the selected roof's corners are draggable squares; a right
 *             click (long-press on a tablet) deletes one; the round handles
 *             on each edge show its length and insert a corner when clicked.
 *   Modules — drawn on one canvas, so a few thousand stay smooth.
 */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const KANSAS_CITY: LatLng = [39.0997, -94.5786];
const FT_PER_M = 3.28084;

function edgeLabel(a: LatLng, b: LatLng): string {
  const m = distance(toLocal(a, a), toLocal(a, b));
  return `${Math.round(m * FT_PER_M)} ft`;
}

export function SolarDesignMap({
  center,
  areas,
  selectedId,
  draft,
  drawing = false,
  editable = true,
  height = 480,
  fitKey = 0,
  onMapClick,
  onSelect,
  onMoveVertex,
  onDeleteVertex,
  onInsertVertex,
}: SolarDesignMapProps) {
  const host = useRef<HTMLDivElement>(null);
  const [L, setL] = useState<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const canvas = useRef<Leaflet.Canvas | null>(null);
  const areaLayer = useRef<Leaflet.LayerGroup | null>(null);
  const moduleLayer = useRef<Leaflet.LayerGroup | null>(null);
  const editLayer = useRef<Leaflet.LayerGroup | null>(null);
  const draftLayer = useRef<Leaflet.LayerGroup | null>(null);
  const cb = useRef({ onMapClick, onSelect, onMoveVertex, onDeleteVertex, onInsertVertex, drawing });
  cb.current = { onMapClick, onSelect, onMoveVertex, onDeleteVertex, onInsertVertex, drawing };

  useEffect(() => {
    let alive = true;
    void import('leaflet').then((mod) => {
      if (alive) setL(((mod as unknown as { default?: typeof Leaflet }).default ?? mod) as typeof Leaflet);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Create the map once.
  useEffect(() => {
    if (!L || !host.current || map.current) return;
    const m = L.map(host.current, {
      center: center ?? KANSAS_CITY,
      zoom: center ? 19 : 11,
      maxZoom: 22,
      zoomSnap: 0.5,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120,
      doubleClickZoom: false,
      attributionControl: true,
    });
    L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, {
      maxNativeZoom: 19,
      maxZoom: 22,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    }).addTo(m);
    canvas.current = L.canvas({ padding: 0.3 });
    areaLayer.current = L.layerGroup().addTo(m);
    moduleLayer.current = L.layerGroup().addTo(m);
    editLayer.current = L.layerGroup().addTo(m);
    draftLayer.current = L.layerGroup().addTo(m);
    m.on('click', (e: Leaflet.LeafletMouseEvent) => {
      if (cb.current.drawing) cb.current.onMapClick?.([e.latlng.lat, e.latlng.lng]);
      else cb.current.onSelect?.(null);
    });
    map.current = m;
    // The host may still be 0-wide on the first frame (react-native-web layout).
    setTimeout(() => m.invalidateSize(), 50);
    setTimeout(() => m.invalidateSize(), 400);
    return () => {
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L]);

  useEffect(() => {
    if (host.current) host.current.style.cursor = drawing ? 'crosshair' : '';
  }, [drawing]);

  // Fit to the roofs (or the site) when asked.
  useEffect(() => {
    const m = map.current;
    if (!L || !m) return;
    m.invalidateSize();
    const pts = areas.flatMap((a) => a.polygon);
    if (pts.length >= 2) m.fitBounds(L.latLngBounds(pts.map((p) => L.latLng(p[0], p[1]))), { padding: [40, 40], maxZoom: 20 });
    else if (center) m.setView(center, 19);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L, fitKey]);

  // Roof outlines + modules.
  useEffect(() => {
    if (!L || !areaLayer.current || !moduleLayer.current) return;
    areaLayer.current.clearLayers();
    moduleLayer.current.clearLayers();
    for (const a of areas) {
      if (a.polygon.length >= 2) {
        const selected = a.id === selectedId;
        const poly = L.polygon(
          a.polygon.map((p) => L.latLng(p[0], p[1])),
          {
            color: selected ? '#FFD27A' : '#E0C27E',
            weight: selected ? 3 : 2,
            dashArray: selected ? undefined : '6 5',
            fillColor: '#C9A55C',
            fillOpacity: selected ? 0.12 : 0.06,
            interactive: !drawing,
          },
        );
        poly.on('click', (e: Leaflet.LeafletMouseEvent) => {
          if (cb.current.drawing) return;
          L.DomEvent.stopPropagation(e);
          cb.current.onSelect?.(a.id);
        });
        poly.bindTooltip(a.name, { sticky: true, direction: 'top' });
        areaLayer.current.addLayer(poly);
      }
      for (const r of placementRects(a)) {
        moduleLayer.current.addLayer(
          L.polygon(
            r.map((p) => L.latLng(p[0], p[1])),
            { renderer: canvas.current ?? undefined, color: '#9DBBDD', weight: 0.6, fillColor: '#13294B', fillOpacity: 0.9, interactive: false },
          ),
        );
      }
    }
  }, [L, areas, selectedId, drawing]);

  // Corner + edge handles for the selected roof.
  useEffect(() => {
    if (!L || !editLayer.current) return;
    editLayer.current.clearLayers();
    if (!editable || drawing) return;
    const a = areas.find((x) => x.id === selectedId);
    if (!a || a.polygon.length < 2) return;
    const ring = a.polygon;
    ring.forEach((p, i) => {
      const marker = L.marker(L.latLng(p[0], p[1]), {
        draggable: true,
        icon: L.divIcon({
          className: '',
          html: '<div style="width:12px;height:12px;background:#fff;border:2px solid #1F4D36;box-sizing:border-box"></div>',
          iconSize: [12, 12],
          iconAnchor: [6, 6],
        }),
        title: 'Drag to move · right-click to delete',
      });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        cb.current.onMoveVertex?.(a.id, i, [ll.lat, ll.lng]);
      });
      marker.on('contextmenu', (e: Leaflet.LeafletMouseEvent) => {
        L.DomEvent.preventDefault(e.originalEvent);
        cb.current.onDeleteVertex?.(a.id, i);
      });
      editLayer.current!.addLayer(marker);
    });
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      if (ring.length < 3 && i === ring.length - 1) return;
      const mid: LatLng = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      const handle = L.marker(L.latLng(mid[0], mid[1]), {
        icon: L.divIcon({
          className: '',
          html: `<div style="transform:translate(-50%,-50%);display:inline-block;white-space:nowrap;padding:1px 6px;border-radius:9px;background:rgba(31,77,54,0.9);color:#fff;font:700 11px -apple-system,Arial;border:1px solid #E0C27E;cursor:copy">${edgeLabel(p, q)}</div>`,
          iconSize: [0, 0],
        }),
        title: 'Click to add a corner here',
      });
      handle.on('click', (e: Leaflet.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        cb.current.onInsertVertex?.(a.id, i + 1, mid);
      });
      editLayer.current!.addLayer(handle);
    });
  }, [L, areas, selectedId, editable, drawing]);

  // The roof being drawn.
  useEffect(() => {
    if (!L || !draftLayer.current) return;
    draftLayer.current.clearLayers();
    if (!draft?.length) return;
    const lls = draft.map((p) => L.latLng(p[0], p[1]));
    if (lls.length >= 2) draftLayer.current.addLayer(L.polyline(lls, { color: '#FFD27A', weight: 3, dashArray: '4 4', interactive: false }));
    draft.forEach((p, i) => {
      draftLayer.current!.addLayer(
        L.circleMarker(L.latLng(p[0], p[1]), {
          radius: i === 0 ? 7 : 5,
          color: '#1F4D36',
          weight: 2,
          fillColor: i === 0 ? '#FFD27A' : '#fff',
          fillOpacity: 1,
          interactive: false,
        }),
      );
      if (i > 0) {
        const a = draft[i - 1];
        const mid = L.latLng((a[0] + p[0]) / 2, (a[1] + p[1]) / 2);
        draftLayer.current!.addLayer(
          L.marker(mid, {
            interactive: false,
            icon: L.divIcon({
              className: '',
              html: `<div style="transform:translate(-50%,-50%);display:inline-block;white-space:nowrap;padding:1px 6px;border-radius:9px;background:rgba(0,0,0,0.7);color:#fff;font:700 11px -apple-system,Arial">${edgeLabel(a, p)}</div>`,
              iconSize: [0, 0],
            }),
          }),
        );
      }
    });
  }, [L, draft]);

  return (
    <View style={{ height, width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#2A2623' }}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} />
    </View>
  );
}

export const CAN_DRAW_ROOFS = true;
