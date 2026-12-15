import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import MapView, { Marker, Polygon, type Region } from 'react-native-maps';

import { colors } from '@/constants/theme';
import { boundsOf } from '@/lib/solar/geo';
import { placementRects } from '@/lib/solar/layout';
import { type LatLng } from '@/lib/solar/types';

import { type SolarDesignMapProps } from './SolarDesignMap.types';

/**
 * The roof design on the PHONE (2026-12-14): READ-ONLY. Apple satellite
 * through react-native-maps (already in the runtime-6+ builds, so this ships
 * by OTA), the saved roof outlines and modules drawn over it. Drawing roofs is
 * a web job (app.dcsolarkc.com); the editor says so.
 */
const MAX_MODULES_DRAWN = 1500;
const KANSAS_CITY: Region = { latitude: 39.0997, longitude: -94.5786, latitudeDelta: 0.3, longitudeDelta: 0.3 };

export function SolarDesignMap({ center, areas, selectedId, height = 320, onSelect }: SolarDesignMapProps) {
  const region = useMemo<Region>(() => {
    const pts: LatLng[] = areas.flatMap((a) => a.polygon);
    const b = boundsOf(pts.length ? pts : center ? [center] : []);
    if (!b) return KANSAS_CITY;
    const latSpan = Math.max(b.north - b.south, 0.0006) * 1.5;
    const lngSpan = Math.max(b.east - b.west, 0.0006) * 1.5;
    return {
      latitude: (b.north + b.south) / 2,
      longitude: (b.east + b.west) / 2,
      latitudeDelta: latSpan,
      longitudeDelta: lngSpan,
    };
    // Only the first fit; the map is the user's after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areas.length, center?.[0], center?.[1]]);

  const modules = useMemo(() => {
    const out: { key: string; coords: { latitude: number; longitude: number }[] }[] = [];
    for (const a of areas) {
      placementRects(a).forEach((r, i) => {
        if (out.length < MAX_MODULES_DRAWN) out.push({ key: `${a.id}:${i}`, coords: r.map((p) => ({ latitude: p[0], longitude: p[1] })) });
      });
    }
    return out;
  }, [areas]);

  return (
    <View style={[styles.box, { height }]}>
      <MapView style={StyleSheet.absoluteFill} mapType="satellite" initialRegion={region} rotateEnabled={false} pitchEnabled={false}>
        {areas
          .filter((a) => a.polygon.length >= 3)
          .map((a) => (
            <Polygon
              key={a.id}
              coordinates={a.polygon.map((p) => ({ latitude: p[0], longitude: p[1] }))}
              strokeColor={a.id === selectedId ? '#FFD27A' : '#E0C27E'}
              strokeWidth={a.id === selectedId ? 3 : 2}
              fillColor="rgba(201,165,92,0.10)"
              tappable
              onPress={() => onSelect?.(a.id)}
            />
          ))}
        {modules.map((m) => (
          <Polygon key={m.key} coordinates={m.coords} strokeColor="#9DBBDD" strokeWidth={0.5} fillColor="rgba(19,41,75,0.9)" />
        ))}
        {!areas.some((a) => a.polygon.length) && center ? (
          <Marker coordinate={{ latitude: center[0], longitude: center[1] }} pinColor={colors.sun} />
        ) : null}
      </MapView>
    </View>
  );
}

export const CAN_DRAW_ROOFS = false;

const styles = StyleSheet.create({
  box: { width: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: colors.surfaceSunk },
});
