import { Direction, TrainPhase } from '@pravaha/contracts';
import { MAHSR_STATIONS, STATION_BY_CODE } from '../../config/stations';

export interface GeoStopPoint {
  stationCode: string;
  distanceKm: number;
  latitude: number;
  longitude: number;
}

export interface RunGeoTelemetry {
  originCode: string;
  destinationCode: string;
  direction: Direction;
  totalDistanceKm: number;
  currentLatitude: number;
  currentLongitude: number;
  headingDeg: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Computes forward geographic bearing in degrees clockwise from True North [0, 360). */
export function computeBearingDeg(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  if (Math.abs(toLat - fromLat) < 1e-7 && Math.abs(toLng - fromLng) < 1e-7) {
    return 0;
  }
  const lat1 = fromLat * DEG_TO_RAD;
  const lat2 = toLat * DEG_TO_RAD;
  const dLon = (toLng - fromLng) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const raw = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
  return Number(raw.toFixed(2));
}

function buildOrderedGeoStops(params: {
  stops?: Array<{ stationCode: string; distanceKm: number }>;
  originCode?: string;
  destinationCode?: string;
  direction?: Direction;
  totalDistanceKm?: number;
}): GeoStopPoint[] {
  const stopOrigCode = params.stops && params.stops.length >= 2 ? params.stops[0]?.stationCode : undefined;
  const stopDestCode =
    params.stops && params.stops.length >= 2
      ? params.stops[params.stops.length - 1]?.stationCode
      : undefined;

  const origCode =
    params.originCode ?? stopOrigCode ?? (params.direction === 'SOUTHBOUND' ? 'SBR' : 'MUM');
  const destCode =
    params.destinationCode ?? stopDestCode ?? (params.direction === 'SOUTHBOUND' ? 'MUM' : 'SBR');
  const origCat = STATION_BY_CODE.get(origCode) ?? MAHSR_STATIONS[0];
  const destCat = STATION_BY_CODE.get(destCode) ?? MAHSR_STATIONS[MAHSR_STATIONS.length - 1];
  const isReverse =
    params.direction === 'SOUTHBOUND' || origCat.sequenceOrder > destCat.sequenceOrder;
  const minSeq = Math.min(origCat.sequenceOrder, destCat.sequenceOrder);
  const maxSeq = Math.max(origCat.sequenceOrder, destCat.sequenceOrder);

  // Trace every physical corridor station between origin and destination so express trains
  // always remain on the continuous track alignment even when skipping intermediate stops.
  const slice = MAHSR_STATIONS.filter(
    (s) => s.sequenceOrder >= minSeq && s.sequenceOrder <= maxSeq
  );
  const ordered = isReverse ? [...slice].reverse() : slice;
  const originKmFromMumbai = ordered[0]?.kmFromMumbai ?? 0;

  return ordered.map((s) => ({
    stationCode: s.code,
    distanceKm: Number(Math.abs(s.kmFromMumbai - originKmFromMumbai).toFixed(2)),
    latitude: s.latitude,
    longitude: s.longitude,
  }));
}

/**
 * Computes authoritative WGS84 geographic coordinates and travel heading from
 * backend stop sequence + verified MAHSR station coordinates.
 */
export function computeRunGeoPosition(params: {
  stops?: Array<{ stationCode: string; distanceKm: number }>;
  originCode?: string;
  destinationCode?: string;
  direction?: Direction;
  totalDistanceKm?: number;
  progressRatio: number;
  currentKm: number;
  phase: TrainPhase;
}): RunGeoTelemetry {
  const orderedStops = buildOrderedGeoStops(params);
  const first = orderedStops[0];
  const last = orderedStops[orderedStops.length - 1];
  const totalDistanceKm = Number(
    (last?.distanceKm || params.totalDistanceKm || 508.2).toFixed(2)
  );

  const origOrder = STATION_BY_CODE.get(first.stationCode)?.sequenceOrder ?? 1;
  const destOrder = STATION_BY_CODE.get(last.stationCode)?.sequenceOrder ?? 12;
  const direction: Direction =
    params.direction ?? (destOrder >= origOrder ? 'NORTHBOUND' : 'SOUTHBOUND');

  const second = orderedStops[1] ?? last;
  const prevToLast = orderedStops[orderedStops.length - 2] ?? first;

  const clampedRatio = Math.max(0, Math.min(1, Number(params.progressRatio || 0)));
  const clampedKm = Math.max(0, Math.min(totalDistanceKm, Number(params.currentKm || 0)));

  if (params.phase === 'SCHEDULED' || clampedRatio <= 0 || clampedKm <= 0) {
    return {
      originCode: first.stationCode,
      destinationCode: last.stationCode,
      direction,
      totalDistanceKm,
      currentLatitude: Number(first.latitude.toFixed(6)),
      currentLongitude: Number(first.longitude.toFixed(6)),
      headingDeg: computeBearingDeg(first.latitude, first.longitude, second.latitude, second.longitude),
    };
  }

  if (params.phase === 'ARRIVED' || clampedRatio >= 1 || clampedKm >= totalDistanceKm) {
    return {
      originCode: first.stationCode,
      destinationCode: last.stationCode,
      direction,
      totalDistanceKm,
      currentLatitude: Number(last.latitude.toFixed(6)),
      currentLongitude: Number(last.longitude.toFixed(6)),
      headingDeg: computeBearingDeg(prevToLast.latitude, prevToLast.longitude, last.latitude, last.longitude),
    };
  }

  // Locate enclosing segment along ordered stop chain using distanceKm when monotonic, else ratio
  const targetKm =
    clampedKm > 0 ? clampedKm : Number((clampedRatio * totalDistanceKm).toFixed(2));

  for (let i = 0; i < orderedStops.length - 1; i++) {
    const a = orderedStops[i];
    const b = orderedStops[i + 1];
    const segLen = b.distanceKm - a.distanceKm;
    if (segLen <= 0) continue;

    if (targetKm <= b.distanceKm || i === orderedStops.length - 2) {
      const frac = Math.max(0, Math.min(1, (targetKm - a.distanceKm) / segLen));
      const lat = a.latitude + (b.latitude - a.latitude) * frac;
      const lng = a.longitude + (b.longitude - a.longitude) * frac;
      return {
        originCode: first.stationCode,
        destinationCode: last.stationCode,
        direction,
        totalDistanceKm,
        currentLatitude: Number(lat.toFixed(6)),
        currentLongitude: Number(lng.toFixed(6)),
        headingDeg: computeBearingDeg(a.latitude, a.longitude, b.latitude, b.longitude),
      };
    }
  }

  return {
    originCode: first.stationCode,
    destinationCode: last.stationCode,
    direction,
    totalDistanceKm,
    currentLatitude: Number(last.latitude.toFixed(6)),
    currentLongitude: Number(last.longitude.toFixed(6)),
    headingDeg: computeBearingDeg(prevToLast.latitude, prevToLast.longitude, last.latitude, last.longitude),
  };
}
