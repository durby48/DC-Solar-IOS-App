import { type LatLng, type RoofArea } from '@/lib/solar/types';

export interface SolarDesignMapProps {
  /** The site; the map opens here at roof level. */
  center: LatLng | null;
  areas: RoofArea[];
  selectedId: string | null;
  /** The outline being drawn (web only). */
  draft?: LatLng[] | null;
  drawing?: boolean;
  editable?: boolean;
  height?: number;
  /** Change it to re-fit the map to the roofs. */
  fitKey?: number;
  onMapClick?: (p: LatLng) => void;
  onSelect?: (id: string | null) => void;
  onMoveVertex?: (areaId: string, index: number, p: LatLng) => void;
  onDeleteVertex?: (areaId: string, index: number) => void;
  onInsertVertex?: (areaId: string, index: number, p: LatLng) => void;
}
