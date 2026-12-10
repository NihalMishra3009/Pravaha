import type { BoardingStatus, Direction, RunMode, TelemetrySource, TrainPhase } from './enums.js';
import {
  computeGeoBearingDeg,
  MAHSR_CORRIDOR_STATIONS,
  type CorridorStationGeometry,
  type ExtrusionFeature,
} from './corridor.js';
import type { RailwayRunSnapshot, SimulationStateSnapshot } from './dtos.js';

export type GeoJsonLngLat = [number, number];

export interface GeoJsonPointGeometry {
  type: 'Point';
  coordinates: GeoJsonLngLat;
}

export interface GeoJsonLineStringGeometry {
  type: 'LineString';
  coordinates: GeoJsonLngLat[];
}

export interface GeoJsonFeature<G, P = Record<string, unknown>> {
  type: 'Feature';
  id?: string | number;
  geometry: G;
  properties: P;
}

export interface GeoJsonFeatureCollection<G, P = Record<string, unknown>> {
  type: 'FeatureCollection';
  features: Array<GeoJsonFeature<G, P>>;
}

/** Shared canonical railway station contract with GeoJSON Point coordinates ([longitude, latitude]). */
export interface RailwayStation {
  code: string;
  name: string;
  shortName: string;
  city: string;
  state: string;
  sequenceOrder: number;
  kmFromMumbai: number;
  latitude: number;
  longitude: number;
  isUnderground: boolean;
  location: GeoJsonPointGeometry;
}

/** Individual track segment linking two consecutive stations along a corridor route. */
export interface RailwayTrack {
  id: string;
  fromStationCode: string;
  toStationCode: string;
  distanceKm: number;
  geometry: GeoJsonLineStringGeometry;
}

/** Shared railway corridor route contract with continuous GeoJSON LineString geometry ([longitude, latitude]). */
export interface RailwayRoute {
  id: string;
  name: string;
  originCode: string;
  destinationCode: string;
  direction?: Direction;
  totalDistanceKm: number;
  geometryMode: 'STATION_SEQUENCE_APPROXIMATE' | 'VERIFIED_GIS_ALIGNMENT';
  stations: RailwayStation[];
  tracks: RailwayTrack[];
  geometry: GeoJsonLineStringGeometry;
}

export interface Train {
  trainId: number;
  trainNumber: string;
  trainName: string;
  direction?: Direction;
  originCode?: string;
  destinationCode?: string;
}

export interface TrainPosition {
  latitude: number;
  longitude: number;
  headingDeg: number;
  speedKmh: number;
  currentKm: number;
  progressRatio: number;
  currentStationCode: string | null;
  nextStationCode: string | null;
  location: GeoJsonPointGeometry;
}

/** Canonical shared simulation snapshot linking RailwayRun/Simulation state, Train identity, and GeoJSON Point position. */
export interface SimulationState {
  simulationId: string;
  trainRunId?: number;
  scheduleId: number;
  runDate?: string;
  runMode?: RunMode;
  status: TrainPhase;
  clockIsRunning: boolean;
  clockVersion?: number;
  eventSeq?: number;
  speedMultiplier: number;
  elapsedSimMinutes: number;
  etaNextStationMin: number;
  etaDestinationMin: number;
  delayMinutes: number;
  activePlatform: number;
  boardingStatus: BoardingStatus;
  telemetrySource?: TelemetrySource;
  isSimulated: boolean;
  train: Train;
  position: TrainPosition;
  updatedAt: string;
}

export function toRailwayStations(
  stations: ReadonlyArray<CorridorStationGeometry> = MAHSR_CORRIDOR_STATIONS,
): RailwayStation[] {
  return stations.map((s) => ({
    ...s,
    location: {
      type: 'Point',
      coordinates: [s.longitude, s.latitude],
    },
  }));
}

export function toStationPointsGeoJson(
  stations: ReadonlyArray<CorridorStationGeometry> = MAHSR_CORRIDOR_STATIONS,
  originCode?: string,
  destinationCode?: string,
): GeoJsonFeatureCollection<
  GeoJsonPointGeometry,
  {
    code: string;
    name: string;
    shortName: string;
    city: string;
    state: string;
    sequenceOrder: number;
    kmFromMumbai: number;
    isUnderground: boolean;
    role: 'origin' | 'destination' | 'intermediate';
  }
> {
  return {
    type: 'FeatureCollection',
    features: stations.map((s) => {
      const role =
        originCode && s.code === originCode
          ? 'origin'
          : destinationCode && s.code === destinationCode
            ? 'destination'
            : 'intermediate';
      return {
        type: 'Feature',
        id: s.code,
        geometry: {
          type: 'Point',
          coordinates: [s.longitude, s.latitude],
        },
        properties: {
          code: s.code,
          name: s.name,
          shortName: s.shortName,
          city: s.city,
          state: s.state,
          sequenceOrder: s.sequenceOrder,
          kmFromMumbai: s.kmFromMumbai,
          isUnderground: s.isUnderground,
          role,
        },
      };
    }),
  };
}

export function buildRailwayRoute(
  stations: ReadonlyArray<CorridorStationGeometry> = MAHSR_CORRIDOR_STATIONS,
  options?: {
    id?: string;
    name?: string;
    direction?: Direction;
  },
): RailwayRoute {
  const ordered = toRailwayStations(stations);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const tracks: RailwayTrack[] = [];
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const a = ordered[i];
    const b = ordered[i + 1];
    tracks.push({
      id: `${a.code}-${b.code}`,
      fromStationCode: a.code,
      toStationCode: b.code,
      distanceKm: Number(Math.abs(b.kmFromMumbai - a.kmFromMumbai).toFixed(2)),
      geometry: {
        type: 'LineString',
        coordinates: [
          [a.longitude, a.latitude],
          [b.longitude, b.latitude],
        ],
      },
    });
  }
  const totalDistanceKm =
    first && last ? Number(Math.abs(last.kmFromMumbai - first.kmFromMumbai).toFixed(2)) : 0;

  return {
    id: options?.id ?? (first && last ? `${first.code}-${last.code}` : 'MUM-SBR'),
    name: options?.name ?? 'Mumbai–Ahmedabad High-Speed Rail Corridor',
    originCode: first?.code ?? 'MUM',
    destinationCode: last?.code ?? 'SBR',
    direction: options?.direction,
    totalDistanceKm,
    geometryMode: 'STATION_SEQUENCE_APPROXIMATE',
    stations: ordered,
    tracks,
    geometry: {
      type: 'LineString',
      coordinates: ordered.map((s) => [s.longitude, s.latitude]),
    },
  };
}

export function toRailwayRouteGeoJson(
  stations: ReadonlyArray<CorridorStationGeometry> = MAHSR_CORRIDOR_STATIONS,
  id = 'mahsr-corridor-line',
): GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { id: string; pointCount: number }> {
  if (stations.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id,
        geometry: {
          type: 'LineString',
          coordinates: stations.map((s) => [s.longitude, s.latitude]),
        },
        properties: {
          id,
          pointCount: stations.length,
        },
      },
    ],
  };
}

export function toTrainPositionGeoJsonPoint(
  snapshot: Pick<
    SimulationStateSnapshot,
    | 'trainRunId'
    | 'scheduleId'
    | 'trainNumber'
    | 'trainName'
    | 'currentLatitude'
    | 'currentLongitude'
    | 'headingDeg'
    | 'currentSpeedKmh'
    | 'progressRatio'
    | 'currentStationCode'
    | 'nextStationCode'
    | 'phase'
  >,
): GeoJsonFeature<
  GeoJsonPointGeometry,
  {
    trainNumber: string;
    trainName: string;
    headingDeg: number;
    speedKmh: number;
    progressRatio: number;
    currentStationCode: string | null;
    nextStationCode: string | null;
    phase: TrainPhase;
  }
> | null {
  if (
    typeof snapshot.currentLatitude !== 'number' ||
    typeof snapshot.currentLongitude !== 'number' ||
    !Number.isFinite(snapshot.currentLatitude) ||
    !Number.isFinite(snapshot.currentLongitude)
  ) {
    return null;
  }
  return {
    type: 'Feature',
    id: snapshot.trainRunId ?? snapshot.scheduleId ?? snapshot.trainNumber,
    geometry: {
      type: 'Point',
      coordinates: [snapshot.currentLongitude, snapshot.currentLatitude],
    },
    properties: {
      trainNumber: snapshot.trainNumber,
      trainName: snapshot.trainName,
      headingDeg: snapshot.headingDeg ?? 0,
      speedKmh: snapshot.currentSpeedKmh,
      progressRatio: snapshot.progressRatio,
      currentStationCode: snapshot.currentStationCode,
      nextStationCode: snapshot.nextStationCode,
      phase: snapshot.phase,
    },
  };
}

export function toSimulationState(snapshot: RailwayRunSnapshot | SimulationStateSnapshot): SimulationState {
  const originFallback = MAHSR_CORRIDOR_STATIONS[0];
  const lat =
    typeof snapshot.currentLatitude === 'number' && Number.isFinite(snapshot.currentLatitude)
      ? snapshot.currentLatitude
      : originFallback.latitude;
  const lng =
    typeof snapshot.currentLongitude === 'number' && Number.isFinite(snapshot.currentLongitude)
      ? snapshot.currentLongitude
      : originFallback.longitude;

  return {
    simulationId: `run_${snapshot.trainRunId ?? snapshot.scheduleId}_${snapshot.runDate ?? 'active'}`,
    trainRunId: snapshot.trainRunId,
    scheduleId: snapshot.scheduleId,
    runDate: snapshot.runDate,
    runMode: snapshot.runMode,
    status: snapshot.phase,
    clockIsRunning: snapshot.clockIsRunning ?? snapshot.isRunning,
    clockVersion: snapshot.clockVersion,
    eventSeq: snapshot.eventSeq,
    speedMultiplier: snapshot.speedMultiplier,
    elapsedSimMinutes: snapshot.elapsedSimMinutes,
    etaNextStationMin: snapshot.etaNextStationMin,
    etaDestinationMin: snapshot.etaDestinationMin,
    delayMinutes: snapshot.delayMinutes,
    activePlatform: snapshot.activePlatform,
    boardingStatus: snapshot.boardingStatus,
    telemetrySource: snapshot.telemetrySource,
    isSimulated: snapshot.isSimulated ?? true,
    train: {
      trainId: snapshot.trainId,
      trainNumber: snapshot.trainNumber,
      trainName: snapshot.trainName,
      direction: snapshot.direction,
      originCode: snapshot.originCode,
      destinationCode: snapshot.destinationCode,
    },
    position: {
      latitude: lat,
      longitude: lng,
      headingDeg: snapshot.headingDeg ?? 0,
      speedKmh: snapshot.currentSpeedKmh,
      currentKm: snapshot.currentKm,
      progressRatio: snapshot.progressRatio,
      currentStationCode: snapshot.currentStationCode,
      nextStationCode: snapshot.nextStationCode,
      location: {
        type: 'Point',
        coordinates: [lng, lat],
      },
    },
    updatedAt: snapshot.updatedAt,
  };
}

function dedupeCoords(coords: GeoJsonLngLat[]): GeoJsonLngLat[] {
  const out: GeoJsonLngLat[] = [];
  for (const pt of coords) {
    const prev = out[out.length - 1];
    if (!prev || Math.abs(prev[0] - pt[0]) > 1e-7 || Math.abs(prev[1] - pt[1]) > 1e-7) {
      out.push(pt);
    }
  }
  return out;
}

/**
 * Splits an ordered corridor polyline (`stations`) at the active train's coordinate or distance progress
 * into two GeoJSON LineString FeatureCollections (`completed` behind the train, `remaining` ahead).
 */
export function splitCorridorRouteAtTrain(input: {
  stations: ReadonlyArray<Pick<CorridorStationGeometry, 'latitude' | 'longitude' | 'kmFromMumbai'>>;
  currentLatitude?: number | null;
  currentLongitude?: number | null;
  progressRatio?: number;
  phase?: TrainPhase | string;
}): {
  completed: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'completed' }>;
  remaining: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'remaining' }>;
  splitPoint: GeoJsonLngLat | null;
} {
  const { stations, currentLatitude, currentLongitude, progressRatio = 0, phase } = input;
  const emptyCompleted: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'completed' }> = {
    type: 'FeatureCollection',
    features: [],
  };
  const emptyRemaining: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'remaining' }> = {
    type: 'FeatureCollection',
    features: [],
  };

  if (stations.length < 2) {
    return { completed: emptyCompleted, remaining: emptyRemaining, splitPoint: null };
  }

  const allCoords: GeoJsonLngLat[] = stations.map((s) => [s.longitude, s.latitude]);

  if (phase === 'ARRIVED' || progressRatio >= 0.9995) {
    return {
      completed: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: 'route-completed',
            geometry: { type: 'LineString', coordinates: allCoords },
            properties: { segment: 'completed' },
          },
        ],
      },
      remaining: emptyRemaining,
      splitPoint: allCoords[allCoords.length - 1],
    };
  }

  const hasCoords =
    typeof currentLatitude === 'number' &&
    typeof currentLongitude === 'number' &&
    Number.isFinite(currentLatitude) &&
    Number.isFinite(currentLongitude);

  let bestSegIdx = 0;
  let splitLng = allCoords[0][0];
  let splitLat = allCoords[0][1];

  if (hasCoords) {
    const cosLat = Math.cos((currentLatitude * Math.PI) / 180) || 1;
    let bestDistSq = Number.POSITIVE_INFINITY;

    for (let i = 0; i < stations.length - 1; i += 1) {
      const a = stations[i];
      const b = stations[i + 1];
      const ax = a.longitude * cosLat;
      const ay = a.latitude;
      const bx = b.longitude * cosLat;
      const by = b.latitude;
      const px = currentLongitude * cosLat;
      const py = currentLatitude;

      const abx = bx - ax;
      const aby = by - ay;
      const lenSq = abx * abx + aby * aby;
      const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq)) : 0;

      const projX = ax + t * abx;
      const projY = ay + t * aby;
      const dx = px - projX;
      const dy = py - projY;
      const distSq = dx * dx + dy * dy;

      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestSegIdx = i;
        splitLng = Number((a.longitude + t * (b.longitude - a.longitude)).toFixed(6));
        splitLat = Number((a.latitude + t * (b.latitude - a.latitude)).toFixed(6));
      }
    }
  } else {
    const ratio = Math.max(0, Math.min(1, progressRatio));
    const totalKm = Math.abs(stations[stations.length - 1].kmFromMumbai - stations[0].kmFromMumbai);
    const targetDelta = ratio * totalKm;
    let bestFound = false;
    for (let i = 0; i < stations.length - 1; i += 1) {
      const aDelta = Math.abs(stations[i].kmFromMumbai - stations[0].kmFromMumbai);
      const bDelta = Math.abs(stations[i + 1].kmFromMumbai - stations[0].kmFromMumbai);
      if (targetDelta <= bDelta || i === stations.length - 2) {
        const span = Math.max(0.001, bDelta - aDelta);
        const t = Math.max(0, Math.min(1, (targetDelta - aDelta) / span));
        bestSegIdx = i;
        splitLng = Number((stations[i].longitude + t * (stations[i + 1].longitude - stations[i].longitude)).toFixed(6));
        splitLat = Number((stations[i].latitude + t * (stations[i + 1].latitude - stations[i].latitude)).toFixed(6));
        bestFound = true;
        break;
      }
    }
    if (!bestFound) {
      splitLng = allCoords[0][0];
      splitLat = allCoords[0][1];
    }
  }

  const splitPoint: GeoJsonLngLat = [splitLng, splitLat];
  const completedCoords = dedupeCoords([...allCoords.slice(0, bestSegIdx + 1), splitPoint]);
  const remainingCoords = dedupeCoords([splitPoint, ...allCoords.slice(bestSegIdx + 1)]);

  const completed: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'completed' }> =
    completedCoords.length >= 2
      ? {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: 'route-completed',
              geometry: { type: 'LineString', coordinates: completedCoords },
              properties: { segment: 'completed' },
            },
          ],
        }
      : emptyCompleted;

  const remaining: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { segment: 'remaining' }> =
    remainingCoords.length >= 2
      ? {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              id: 'route-remaining',
              geometry: { type: 'LineString', coordinates: remainingCoords },
              properties: { segment: 'remaining' },
            },
          ],
        }
      : emptyRemaining;

  return { completed, remaining, splitPoint };
}

const DEG_TO_RAD_GEO = Math.PI / 180;

function projectOffsetRing(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
  halfWidthMeters: number,
  lateralCenterMeters = 0
): Array<[number, number]> {
  const midLat = (aLat + bLat) * 0.5;
  const mPerDegLat = 111320;
  const mPerDegLng = Math.max(10000, 111320 * Math.cos(midLat * DEG_TO_RAD_GEO));
  const heading = computeGeoBearingDeg(aLat, aLng, bLat, bLng);
  const rad = heading * DEG_TO_RAD_GEO;
  const rightEast = Math.cos(rad);
  const rightNorth = -Math.sin(rad);

  const dLatL = ((lateralCenterMeters - halfWidthMeters) * rightNorth) / mPerDegLat;
  const dLngL = ((lateralCenterMeters - halfWidthMeters) * rightEast) / mPerDegLng;
  const dLatR = ((lateralCenterMeters + halfWidthMeters) * rightNorth) / mPerDegLat;
  const dLngR = ((lateralCenterMeters + halfWidthMeters) * rightEast) / mPerDegLng;

  return [
    [aLng + dLngL, aLat + dLatL],
    [bLng + dLngL, bLat + dLatL],
    [bLng + dLngR, bLat + dLatR],
    [aLng + dLngR, aLat + dLatR],
    [aLng + dLngL, aLat + dLatL],
  ];
}

function projectBoxAtPoint(
  lat: number,
  lng: number,
  headingDeg: number,
  lengthM: number,
  widthM: number,
  forwardOffsetM = 0,
  rightOffsetM = 0
): Array<[number, number]> {
  const rad = headingDeg * DEG_TO_RAD_GEO;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const mPerDegLat = 111320;
  const mPerDegLng = Math.max(10000, 111320 * Math.cos(lat * DEG_TO_RAD_GEO));
  const hl = lengthM * 0.5;
  const hw = widthM * 0.5;

  const toCoord = (rOff: number, fOff: number): [number, number] => {
    const eastM = rOff * cosH + fOff * sinH;
    const northM = -rOff * sinH + fOff * cosH;
    return [lng + eastM / mPerDegLng, lat + northM / mPerDegLat];
  };

  const p0 = toCoord(rightOffsetM - hw, forwardOffsetM - hl);
  const p1 = toCoord(rightOffsetM + hw, forwardOffsetM - hl);
  const p2 = toCoord(rightOffsetM + hw, forwardOffsetM + hl);
  const p3 = toCoord(rightOffsetM - hw, forwardOffsetM + hl);
  return [p0, p1, p2, p3, p0];
}

/**
 * Generates physical 3D railway infrastructure polygons aligned to the ordered MAHSR corridor:
 * elevated concrete viaduct decks & bridge piers, underground tunnel portals (BKC & Thane),
 * crushed-stone ballast, rhythmic sleepers around stations, twin steel rails, and 3D station canopies.
 */
export function buildCorridor3dInfrastructureGeoJson(
  stations: ReadonlyArray<{
    code: string;
    latitude: number;
    longitude: number;
    isUnderground?: boolean;
  }> = MAHSR_CORRIDOR_STATIONS,
  focusedTrain?: { latitude: number; longitude: number; headingDeg: number } | null
): { type: 'FeatureCollection'; features: ExtrusionFeature[] } {
  if (stations.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }

  const features: ExtrusionFeature[] = [];

  for (let i = 0; i < stations.length - 1; i += 1) {
    const a = stations[i];
    const b = stations[i + 1];
    const heading = computeGeoBearingDeg(a.latitude, a.longitude, b.latitude, b.longitude);
    const isUndergroundStretch = Boolean(a.isUnderground && b.isUnderground);

    if (isUndergroundStretch) {
      // Underground tunnel alignment corridor (sunken cut-and-cover vault casing)
      features.push({
        type: 'Feature',
        id: `tunnel-vault-${a.code}-${b.code}`,
        properties: { part: 'tunnel-vault', base: 0, height: 4.5, color: '#0b1526' },
        geometry: {
          type: 'Polygon',
          coordinates: [projectOffsetRing(a.latitude, a.longitude, b.latitude, b.longitude, 7.5)],
        },
      });
    } else {
      // Elevated Viaduct Girder Box
      features.push({
        type: 'Feature',
        id: `viaduct-deck-${a.code}-${b.code}`,
        properties: { part: 'viaduct-deck', base: 9.0, height: 11.6, color: '#263449' },
        geometry: {
          type: 'Polygon',
          coordinates: [projectOffsetRing(a.latitude, a.longitude, b.latitude, b.longitude, 6.2)],
        },
      });

      // Rhythmic concrete bridge piers supporting elevated spans
      const pierCount = 12;
      for (let p = 1; p < pierCount; p += 1) {
        const t = p / pierCount;
        const pLat = a.latitude + (b.latitude - a.latitude) * t;
        const pLng = a.longitude + (b.longitude - a.longitude) * t;
        features.push({
          type: 'Feature',
          id: `viaduct-pier-${a.code}-${b.code}-${p}`,
          properties: { part: 'viaduct-pier', base: 0, height: 9.2, color: '#172133' },
          geometry: {
            type: 'Polygon',
            coordinates: [projectBoxAtPoint(pLat, pLng, heading, 5.5, 4.2)],
          },
        });
      }
    }

    const baseTrackZ = isUndergroundStretch ? 2.5 : 11.6;
    // Crushed ballast prism (double-track width)
    features.push({
      type: 'Feature',
      id: `ballast-${a.code}-${b.code}`,
      properties: {
        part: 'ballast',
        base: baseTrackZ,
        height: baseTrackZ + 0.9,
        color: '#334155',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [projectOffsetRing(a.latitude, a.longitude, b.latitude, b.longitude, 5.8)],
      },
    });

    // Double-track 4 parallel metallic steel rails (Up/Down tracks at +/-3.0m, gauge +/-1.25m)
    [-4.25, -1.75, 1.75, 4.25].forEach((offsetM, rIdx) => {
      features.push({
        type: 'Feature',
        id: `rail-${rIdx}-${a.code}-${b.code}`,
        properties: {
          part: rIdx % 2 === 0 ? 'rail-left' : 'rail-right',
          base: baseTrackZ + 0.9,
          height: baseTrackZ + 2.1,
          color: '#e2e8f0',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [
            projectOffsetRing(a.latitude, a.longitude, b.latitude, b.longitude, 0.72, offsetM),
          ],
        },
      });
    });
  }

  // Station platforms, canopies, dense sleepers & underground portals
  stations.forEach((st, idx) => {
    const prev = stations[Math.max(0, idx - 1)];
    const next = stations[Math.min(stations.length - 1, idx + 1)];
    const heading = computeGeoBearingDeg(prev.latitude, prev.longitude, next.latitude, next.longitude);
    const isEndpoint = idx === 0 || idx === stations.length - 1;
    const isUnderground = Boolean(st.isUnderground);
    const baseZ = isUnderground ? 2.5 : 11.6;

    // Dense 3D sleepers +/- 180m around station approaches
    for (let sOff = -180; sOff <= 180; sOff += 20) {
      features.push({
        type: 'Feature',
        id: `sleeper-${st.code}-${sOff}`,
        properties: {
          part: 'sleeper',
          base: baseZ + 0.75,
          height: baseZ + 1.05,
          color: '#64748b',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [projectBoxAtPoint(st.latitude, st.longitude, heading, 1.6, 6.2, sOff, 0)],
        },
      });
    }

    if (isUnderground) {
      // Twin portal walls for underground tunnel station (BKC / Thane)
      features.push({
        type: 'Feature',
        id: `portal-${st.code}`,
        properties: { part: 'tunnel-portal', base: 0, height: 9.0, color: '#0f172a' },
        geometry: {
          type: 'Polygon',
          coordinates: [projectBoxAtPoint(st.latitude, st.longitude, heading, 44, 18, 0, 0)],
        },
      });
      features.push({
        type: 'Feature',
        id: `portal-arch-${st.code}`,
        properties: { part: 'tunnel-arch', base: 9.0, height: 10.5, color: '#0284c7' },
        geometry: {
          type: 'Polygon',
          coordinates: [projectBoxAtPoint(st.latitude, st.longitude, heading, 16, 18.4, 0, 0)],
        },
      });
    }

    // Twin station boarding platforms flanking the tracks
    [-11, 11].forEach((sideM, pIdx) => {
      features.push({
        type: 'Feature',
        id: `platform-${st.code}-${pIdx}`,
        properties: {
          part: 'platform',
          base: isUnderground ? 2 : 11.4,
          height: isUnderground ? 6.5 : 14.5,
          color: '#1e293b',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [
            projectBoxAtPoint(
              st.latitude,
              st.longitude,
              heading,
              isEndpoint ? 340 : 240,
              9.5,
              0,
              sideM
            ),
          ],
        },
      });
    });

    // Architectural station canopy roof
    features.push({
      type: 'Feature',
      id: `canopy-${st.code}`,
      properties: {
        part: 'concourse',
        base: isUnderground ? 8.5 : 17.5,
        height: isUnderground ? 13.0 : 22.0,
        color: idx === 0 ? '#0ea5e9' : isEndpoint ? '#38bdf8' : '#1d4ed8',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [
          projectBoxAtPoint(st.latitude, st.longitude, heading, isEndpoint ? 260 : 180, 32, 0, 0),
        ],
      },
    });
  });

  // High-detail concrete sleepers immediately around the live active train
  if (
    focusedTrain &&
    Number.isFinite(focusedTrain.latitude) &&
    Number.isFinite(focusedTrain.longitude)
  ) {
    for (let d = -520; d <= 520; d += 18) {
      features.push({
        type: 'Feature',
        id: `train-sleeper-${d}`,
        properties: { part: 'sleeper', base: 12.45, height: 13.0, color: '#94a3b8' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            projectBoxAtPoint(
              focusedTrain.latitude,
              focusedTrain.longitude,
              focusedTrain.headingDeg,
              2.2,
              10.6,
              d,
              0
            ),
          ],
        },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

export interface RouteTransformSample {
  longitude: number;
  latitude: number;
  headingDeg: number;
  segmentIndex: number;
  distanceMeters: number;
}

/**
 * Evaluates a point & track tangent along any multi-vertex LineString railway alignment
 * (preserving every intermediate curved vertex) at `progressRatio` + `longitudinalOffsetM`.
 */
export function evaluateRoutePositionAndTransform(
  routeCoords: ReadonlyArray<GeoJsonLngLat>,
  progressRatio: number,
  longitudinalOffsetM = 0
): RouteTransformSample {
  if (routeCoords.length === 0) {
    const fb = MAHSR_CORRIDOR_STATIONS[0];
    return { longitude: fb.longitude, latitude: fb.latitude, headingDeg: 356, segmentIndex: 0, distanceMeters: 0 };
  }
  if (routeCoords.length === 1) {
    return {
      longitude: routeCoords[0][0],
      latitude: routeCoords[0][1],
      headingDeg: 0,
      segmentIndex: 0,
      distanceMeters: 0,
    };
  }

  const cumDist: number[] = [0];
  for (let i = 0; i < routeCoords.length - 1; i += 1) {
    const [lngA, latA] = routeCoords[i];
    const [lngB, latB] = routeCoords[i + 1];
    const midLat = (latA + latB) * 0.5;
    const dx = (lngB - lngA) * 111320 * Math.cos(midLat * DEG_TO_RAD_GEO);
    const dy = (latB - latA) * 111320;
    cumDist.push(cumDist[i] + Math.hypot(dx, dy));
  }

  const totalM = Math.max(1, cumDist[cumDist.length - 1]);
  const targetM = Math.max(
    0,
    Math.min(totalM, Math.max(0, Math.min(1, progressRatio)) * totalM + longitudinalOffsetM)
  );

  for (let i = 0; i < routeCoords.length - 1; i += 1) {
    const d0 = cumDist[i];
    const d1 = cumDist[i + 1];
    if (targetM <= d1 || i === routeCoords.length - 2) {
      const span = Math.max(0.01, d1 - d0);
      const t = Math.max(0, Math.min(1, (targetM - d0) / span));
      const [lngA, latA] = routeCoords[i];
      const [lngB, latB] = routeCoords[i + 1];
      return {
        longitude: Number((lngA + (lngB - lngA) * t).toFixed(6)),
        latitude: Number((latA + (latB - latA) * t).toFixed(6)),
        headingDeg: computeGeoBearingDeg(latA, lngA, latB, lngB),
        segmentIndex: i,
        distanceMeters: targetM,
      };
    }
  }

  const last = routeCoords[routeCoords.length - 1];
  const prev = routeCoords[routeCoords.length - 2];
  return {
    longitude: last[0],
    latitude: last[1],
    headingDeg: computeGeoBearingDeg(prev[1], prev[0], last[1], last[0]),
    segmentIndex: routeCoords.length - 2,
    distanceMeters: totalM,
  };
}

/**
 * Anchors a train car at an exact WGS84 track coordinate by orthogonally projecting
 * `(anchorLat, anchorLng)` onto `routeCoords` and stepping `longitudinalOffsetM` along the curve.
 */
export function evaluateRoutePositionAtGeoPoint(
  routeCoords: ReadonlyArray<GeoJsonLngLat>,
  anchorLat: number,
  anchorLng: number,
  longitudinalOffsetM = 0
): RouteTransformSample {
  if (routeCoords.length < 2) {
    return evaluateRoutePositionAndTransform(routeCoords, 0, longitudinalOffsetM);
  }

  const cumDist: number[] = [0];
  let bestDistSq = Infinity;
  let bestMeters = 0;

  for (let i = 0; i < routeCoords.length - 1; i += 1) {
    const [lngA, latA] = routeCoords[i];
    const [lngB, latB] = routeCoords[i + 1];
    const midLat = (latA + latB) * 0.5;
    const mPerDegLng = Math.max(10000, 111320 * Math.cos(midLat * DEG_TO_RAD_GEO));
    const dx = (lngB - lngA) * mPerDegLng;
    const dy = (latB - latA) * 111320;
    const segLen = Math.hypot(dx, dy);
    cumDist.push(cumDist[i] + segLen);

    const px = (anchorLng - lngA) * mPerDegLng;
    const py = (anchorLat - latA) * 111320;
    const segSq = Math.max(1e-4, dx * dx + dy * dy);
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / segSq));
    const rx = px - t * dx;
    const ry = py - t * dy;
    const dSq = rx * rx + ry * ry;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestMeters = cumDist[i] + t * segLen;
    }
  }

  const totalM = Math.max(1, cumDist[cumDist.length - 1]);
  const targetM = Math.max(0, Math.min(totalM, bestMeters + longitudinalOffsetM));
  return evaluateRoutePositionAndTransform(routeCoords, targetM / totalM, 0);
}

/**
 * Generates an articulated Holographic 3D White & Electric-Blue High-Speed Train consist
 * positioned directly on top of the double-track rails along the active route alignment.
 */
export function buildDigitalTwinBulletTrain3dGeoJson(
  lat: number,
  lng: number,
  headingDeg: number,
  zoomLevel = 13.5,
  routeAlignmentCoords?: ReadonlyArray<GeoJsonLngLat>,
  progressRatio?: number
): { type: 'FeatureCollection'; features: ExtrusionFeature[] } {
  const zoomDelta = Math.max(0, 13.8 - zoomLevel);
  const scaleFactor = Math.min(26, Math.pow(1.62, zoomDelta));
  const carLen = 62 * scaleFactor;
  const w = 16 * scaleFactor;
  const hScale = Math.min(8, Math.max(2.6, Math.pow(1.36, zoomDelta) * 2.6));
  const railTopZ = 14.0;

  const features: ExtrusionFeature[] = [];

  const getCarTransform = (forwardOffsetM: number) => {
    if (routeAlignmentCoords && routeAlignmentCoords.length >= 2) {
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return evaluateRoutePositionAtGeoPoint(routeAlignmentCoords, lat, lng, forwardOffsetM);
      }
      if (typeof progressRatio === 'number' && Number.isFinite(progressRatio)) {
        return evaluateRoutePositionAndTransform(routeAlignmentCoords, progressRatio, forwardOffsetM);
      }
    }
    const rad = headingDeg * DEG_TO_RAD_GEO;
    const mPerDegLat = 111320;
    const mPerDegLng = Math.max(10000, 111320 * Math.cos(lat * DEG_TO_RAD_GEO));
    return {
      latitude: lat + (forwardOffsetM * Math.cos(rad)) / mPerDegLat,
      longitude: lng + (forwardOffsetM * Math.sin(rad)) / mPerDegLng,
      headingDeg,
    };
  };

  // Lead aerodynamic bullet nose car aligned along curve tangent at lead offset
  const leadTf = getCarTransform(1.45 * carLen);
  const radL = leadTf.headingDeg * DEG_TO_RAD_GEO;
  const sinL = Math.sin(radL);
  const cosL = Math.cos(radL);
  const mPerDegLatL = 111320;
  const mPerDegLngL = Math.max(10000, 111320 * Math.cos(leadTf.latitude * DEG_TO_RAD_GEO));
  const toLeadLonLat = (rightM: number, forwardM: number): [number, number] => {
    const eastM = rightM * cosL + forwardM * sinL;
    const northM = -rightM * sinL + forwardM * cosL;
    return [leadTf.longitude + eastM / mPerDegLngL, leadTf.latitude + northM / mPerDegLatL];
  };

  const noseTip = 0.65 * carLen;
  const noseRear = -0.45 * carLen;
  const noseRing: Array<[number, number]> = [
    toLeadLonLat(0, noseTip),
    toLeadLonLat(w * 0.44, noseTip - carLen * 0.35),
    toLeadLonLat(w * 0.52, noseRear),
    toLeadLonLat(-w * 0.52, noseRear),
    toLeadLonLat(-w * 0.44, noseTip - carLen * 0.35),
    toLeadLonLat(0, noseTip),
  ];

  const visorRing: Array<[number, number]> = [
    toLeadLonLat(0, noseTip - carLen * 0.16),
    toLeadLonLat(w * 0.32, noseTip - carLen * 0.44),
    toLeadLonLat(w * 0.34, noseTip - carLen * 0.7),
    toLeadLonLat(-w * 0.34, noseTip - carLen * 0.7),
    toLeadLonLat(-w * 0.32, noseTip - carLen * 0.44),
    toLeadLonLat(0, noseTip - carLen * 0.16),
  ];

  // Cyan holographic rail glow aura directly under the Shinkansen consist
  features.push({
    type: 'Feature',
    id: 'dt-train-holo-aura',
    properties: {
      part: 'holo-aura',
      base: railTopZ - 0.6,
      height: railTopZ + 0.35 * hScale,
      color: '#38BDF8',
    },
    geometry: {
      type: 'Polygon',
      coordinates: [projectBoxAtPoint(leadTf.latitude, leadTf.longitude, leadTf.headingDeg, carLen * 4.4, w * 1.45, -1.45 * carLen, 0)],
    },
  });

  features.push({
    type: 'Feature',
    id: 'dt-train-lead-hull',
    properties: {
      part: 'lead-hull',
      base: railTopZ + 0.4 * hScale,
      height: railTopZ + 4.4 * hScale,
      color: '#F8FAFC',
    },
    geometry: { type: 'Polygon', coordinates: [noseRing] },
  });

  features.push({
    type: 'Feature',
    id: 'dt-train-lead-visor',
    properties: {
      part: 'cockpit-visor',
      base: railTopZ + 3.4 * hScale,
      height: railTopZ + 5.2 * hScale,
      color: '#0284C7',
    },
    geometry: { type: 'Polygon', coordinates: [visorRing] },
  });

  // Connected articulated carriages following exact curve tangents along route alignment
  [0.4 * carLen, -0.68 * carLen, -1.76 * carLen].forEach((fOff, idx) => {
    const carTf = getCarTransform(fOff);
    const cLen = carLen * 0.92;
    features.push({
      type: 'Feature',
      id: `dt-train-coach-${idx}-bogie`,
      properties: {
        part: 'bogie',
        base: railTopZ,
        height: railTopZ + 1.1 * hScale,
        color: '#0F172A',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [projectBoxAtPoint(carTf.latitude, carTf.longitude, carTf.headingDeg, cLen, w * 0.88, 0, 0)],
      },
    });
    features.push({
      type: 'Feature',
      id: `dt-train-coach-${idx}-body`,
      properties: {
        part: 'body',
        base: railTopZ + 1.1 * hScale,
        height: railTopZ + 4.4 * hScale,
        color: '#F8FAFC',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [projectBoxAtPoint(carTf.latitude, carTf.longitude, carTf.headingDeg, cLen * 0.98, w, 0, 0)],
      },
    });
    features.push({
      type: 'Feature',
      id: `dt-train-coach-${idx}-stripe`,
      properties: {
        part: 'blue-stripe',
        base: railTopZ + 4.4 * hScale,
        height: railTopZ + 5.25 * hScale,
        color: idx === 1 ? '#38BDF8' : '#0284C7',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [projectBoxAtPoint(carTf.latitude, carTf.longitude, carTf.headingDeg, cLen * 0.9, w * 0.54, 0, 0)],
      },
    });
  });

  return { type: 'FeatureCollection', features };
}

/**
 * Shared Dark 3D Digital Twin MapLibre Style Specification usable cleanly on BOTH Web and Mobile:
 * - Deep charcoal / navy geographical canvas (`#090e1a`)
 * - Dark navy water bodies (`#0a1a30`)
 * - Subtle dark grey road hierarchy
 * - Authentic 3D extruded buildings (`render_height` with estimated `14m` fallback where missing)
 * - Terrarium DEM hillshade terrain depth + toggleable satellite overlay layer
 */
export function buildDarkDigitalTwinMapStyle(options?: {
  includeSatelliteSource?: boolean;
  satelliteVisible?: boolean;
  includeDemTerrain?: boolean;
}): Record<string, unknown> {
  const includeSat = options?.includeSatelliteSource ?? true;
  const satVisible = options?.satelliteVisible ?? false;
  const includeDem = options?.includeDemTerrain ?? true;

  const sources: Record<string, unknown> = {
    openmaptiles: {
      type: 'vector',
      url: 'https://tiles.openfreemap.org/planet',
    },
  };
  if (includeSat) {
    sources['esri-sat'] = {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
    };
  }
  if (includeDem) {
    sources['mahsr-dem'] = {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 11,
    };
  }

  const layers: Array<Record<string, unknown>> = [
    {
      id: 'digital-twin-bg',
      type: 'background',
      paint: { 'background-color': '#090e1a' },
    },
    {
      id: 'landuse-urban',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landuse',
      minzoom: 9,
      paint: {
        'fill-color': [
          'match',
          ['get', 'class'],
          'park',
          '#0d1f26',
          'residential',
          '#0e1525',
          '#0c1321',
        ],
        'fill-opacity': 0.85,
      },
    },
    {
      id: 'water-bodies',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'water',
      paint: { 'fill-color': '#0b1e36' },
    },
    {
      id: 'waterways',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'waterway',
      minzoom: 8,
      paint: {
        'line-color': '#133154',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 14, 2.2],
      },
    },
  ];

  if (includeSat) {
    layers.push({
      id: 'esri-sat-layer',
      type: 'raster',
      source: 'esri-sat',
      layout: { visibility: satVisible ? 'visible' : 'none' },
      paint: { 'raster-opacity': 0.72, 'raster-saturation': -0.25 },
    });
  }

  if (includeDem) {
    layers.push({
      id: 'mahsr-hillshade',
      type: 'hillshade',
      source: 'mahsr-dem',
      paint: {
        'hillshade-exaggeration': 0.55,
        'hillshade-shadow-color': '#030712',
        'hillshade-highlight-color': '#334155',
        'hillshade-accent-color': '#1e293b',
        'hillshade-illumination-anchor': 'map',
      },
    });
  }

  layers.push(
    {
      id: 'state-boundaries',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'boundary',
      minzoom: 4,
      filter: ['in', 'admin_level', 2, 4],
      paint: {
        'line-color': 'rgba(100, 116, 139, 0.42)',
        'line-width': 1.1,
        'line-dasharray': [3, 2],
      },
    },
    {
      id: 'roads-minor',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 11,
      filter: ['in', 'class', 'minor', 'service', 'street'],
      paint: {
        'line-color': '#233045',
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.7, 15, 2.8],
      },
    },
    {
      id: 'roads-major-casing',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 8,
      filter: ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary'],
      paint: {
        'line-color': '#0b1220',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.6, 14, 6.2],
      },
    },
    {
      id: 'roads-major-inner',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 8,
      filter: ['in', 'class', 'motorway', 'trunk', 'primary', 'secondary'],
      paint: {
        'line-color': [
          'match',
          ['get', 'class'],
          'motorway',
          '#475569',
          'trunk',
          '#384860',
          '#2e3d54',
        ],
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.9, 14, 4.0],
      },
    },
    // Existing OSM rail tracks subtle baseline (distinct from highlighted PRAVAHA HSR digital twin tracks)
    {
      id: 'existing-ir-rail',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 10,
      filter: ['==', 'class', 'rail'],
      paint: {
        'line-color': '#4b5b75',
        'line-width': 1.4,
        'line-dasharray': [3, 2],
      },
    },
    // Real 3D Building Footprints & Height-Graded Extrusions (estimated 15m fallback where height tag is absent)
    {
      id: 'building-3d',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 13,
      filter: ['!', ['has', 'hide_3d']],
      paint: {
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 15],
        'fill-extrusion-color': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'render_height'], 15],
          0,
          '#223047',
          22,
          '#2c3f5e',
          55,
          '#39527a',
          120,
          '#4d6fa1',
        ],
        'fill-extrusion-opacity': 0.94,
      },
    },
    {
      id: 'place-labels',
      type: 'symbol',
      source: 'openmaptiles',
      'source-layer': 'place',
      minzoom: 4,
      filter: ['in', 'class', 'city', 'town', 'suburb'],
      layout: {
        'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 5, 9.5, 11, 12],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': '#94a3b8',
        'text-halo-color': '#090e1a',
        'text-halo-width': 1.6,
      },
    }
  );

  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    light: {
      anchor: 'viewport',
      color: '#e2e8f0',
      intensity: 0.65,
      position: [1.5, 210, 35],
    },
    sources,
    layers,
  };
}

