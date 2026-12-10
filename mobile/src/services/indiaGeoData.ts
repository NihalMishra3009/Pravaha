import {
  CORRIDOR_CONSTANTS,
  MAHSR_CORRIDOR_BOUNDS,
  MAHSR_CORRIDOR_STATIONS,
} from '@pravaha/contracts';

/**
 * Authoritative MAHSR 12-station coordinate catalogue imported directly
 * from `@pravaha/contracts` so Web, Mobile, and Backend share the exact
 * same verified corridor station sequence and fallback coordinates.
 */
export interface CorridorStationCoord {
  code: string;
  name: string;
  shortName: string;
  sequenceOrder: number;
  kmFromMumbai: number;
  latitude: number;
  longitude: number;
}

export const VERIFIED_CORRIDOR_STATIONS: CorridorStationCoord[] =
  MAHSR_CORRIDOR_STATIONS.map((s) => ({
    code: s.code,
    name: s.name,
    shortName: s.shortName,
    sequenceOrder: s.sequenceOrder,
    kmFromMumbai: s.kmFromMumbai,
    latitude: s.latitude,
    longitude: s.longitude,
  }));

export const STATION_COORD_BY_CODE = new Map<string, CorridorStationCoord>(
  VERIFIED_CORRIDOR_STATIONS.map((s) => [s.code, s])
);

export { CORRIDOR_CONSTANTS, MAHSR_CORRIDOR_BOUNDS };

export const INDIA_COASTLINE_RING: Array<[number, number]> = [
  [68.18, 23.68],
  [68.85, 22.95],
  [68.96, 22.24],
  [69.6, 21.64],
  [70.38, 20.89],
  [70.95, 20.71],
  [72.15, 21.75],
  [72.55, 22.28],
  [72.62, 21.7],
  [72.66, 21.12],
  [72.83, 20.41],
  [72.72, 19.79],
  [72.77, 19.45],
  [72.8, 19.04],
  [72.92, 18.88],
  [73.3, 17.0],
  [73.8, 15.49],
  [74.84, 12.87],
  [76.26, 9.93],
  [77.54, 8.08],
  [78.95, 9.28],
  [79.85, 10.76],
  [80.28, 13.08],
  [81.1, 15.8],
  [83.31, 17.69],
  [85.85, 19.8],
  [87.55, 21.45],
  [88.36, 21.65],
  [88.9, 24.1],
  [89.8, 26.2],
  [92.75, 24.8],
  [94.7, 26.8],
  [97.1, 28.2],
  [91.8, 27.8],
  [88.5, 27.9],
  [84.5, 27.5],
  [80.2, 30.1],
  [78.9, 32.5],
  [77.6, 35.4],
  [74.5, 34.4],
  [74.8, 31.6],
  [73.1, 29.8],
  [70.2, 27.0],
  [70.9, 24.6],
  [68.8, 24.2],
  [68.18, 23.68],
];
