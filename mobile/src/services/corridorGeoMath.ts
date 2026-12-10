import {
  buildBulletTrain3dGeoJson,
  buildStationTerminals3dGeoJson,
  computeGeoBearingDeg,
} from '@pravaha/contracts';
import type { BookingDetail, SimulationStateSnapshot, Station } from '../types/models';
import {
  STATION_COORD_BY_CODE,
  VERIFIED_CORRIDOR_STATIONS,
  type CorridorStationCoord,
} from './indiaGeoData';

export { buildStationTerminals3dGeoJson };

export function computeMobileBearingDeg(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  return computeGeoBearingDeg(fromLat, fromLng, toLat, toLng);
}

export interface MobileResolvedRoute {
  orderedStations: CorridorStationCoord[];
  originCode: string;
  destinationCode: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  totalKm: number;
  currentLatitude: number;
  currentLongitude: number;
  headingDeg: number;
  progressRatio: number;
}

export function buildOrderedCorridorRoute(
  stations: Station[],
  originCode?: string,
  destinationCode?: string,
  directionHint?: 'NORTHBOUND' | 'SOUTHBOUND'
): CorridorStationCoord[] {
  const catalog =
    stations.length >= 2
      ? [...stations]
          .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
          .map((s) => ({
            code: s.code,
            name: s.name,
            shortName: s.shortName,
            sequenceOrder: s.sequenceOrder,
            kmFromMumbai: s.kmFromMumbai,
            latitude: s.latitude,
            longitude: s.longitude,
          }))
      : VERIFIED_CORRIDOR_STATIONS;

  const origIdx = originCode ? catalog.findIndex((s) => s.code === originCode) : -1;
  const destIdx = destinationCode ? catalog.findIndex((s) => s.code === destinationCode) : -1;

  if (origIdx !== -1 && destIdx !== -1) {
    const lo = Math.min(origIdx, destIdx);
    const hi = Math.max(origIdx, destIdx);
    const slice = catalog.slice(lo, hi + 1);
    return origIdx <= destIdx ? slice : [...slice].reverse();
  }

  return directionHint === 'SOUTHBOUND' ? [...catalog].reverse() : catalog;
}

/**
 * Resolves authoritative geo coordinates & directional heading for Mobile Live Journey.
 * Always prioritizes backend `currentLatitude`/`currentLongitude`/`headingDeg` and only
 * interpolates verified station coordinates as an offline/legacy-payload fallback.
 */
export function resolveMobileLiveGeo(
  booking: BookingDetail,
  sim: SimulationStateSnapshot | null,
  stations: Station[]
): MobileResolvedRoute {
  const originCode = sim?.originCode ?? booking.origin.code;
  const destinationCode = sim?.destinationCode ?? booking.destination.code;
  const direction = sim?.direction ?? booking.direction;
  const orderedStations = buildOrderedCorridorRoute(
    stations,
    originCode,
    destinationCode,
    direction
  );

  const first =
    orderedStations[0] ??
    STATION_COORD_BY_CODE.get(originCode) ??
    VERIFIED_CORRIDOR_STATIONS[0];
  const last =
    orderedStations[orderedStations.length - 1] ??
    STATION_COORD_BY_CODE.get(destinationCode) ??
    VERIFIED_CORRIDOR_STATIONS[VERIFIED_CORRIDOR_STATIONS.length - 1];
  const second = orderedStations[1] ?? last;
  const prevToLast = orderedStations[orderedStations.length - 2] ?? first;
  const totalKm = Math.max(
    1,
    sim?.totalDistanceKm ?? Math.abs(last.kmFromMumbai - first.kmFromMumbai)
  );
  const progressRatio = Math.max(0, Math.min(1, sim?.progressRatio ?? 0));

  if (
    sim &&
    typeof sim.currentLatitude === 'number' &&
    typeof sim.currentLongitude === 'number' &&
    Number.isFinite(sim.currentLatitude) &&
    Number.isFinite(sim.currentLongitude)
  ) {
    return {
      orderedStations,
      originCode: first.code,
      destinationCode: last.code,
      direction,
      totalKm,
      currentLatitude: sim.currentLatitude,
      currentLongitude: sim.currentLongitude,
      headingDeg:
        typeof sim.headingDeg === 'number'
          ? sim.headingDeg
          : direction === 'SOUTHBOUND'
            ? 176
            : 356,
      progressRatio,
    };
  }

  if (!sim || sim.phase === 'SCHEDULED' || progressRatio <= 0) {
    return {
      orderedStations,
      originCode: first.code,
      destinationCode: last.code,
      direction,
      totalKm,
      currentLatitude: first.latitude,
      currentLongitude: first.longitude,
      headingDeg: computeMobileBearingDeg(
        first.latitude,
        first.longitude,
        second.latitude,
        second.longitude
      ),
      progressRatio: 0,
    };
  }

  if (sim.phase === 'ARRIVED' || progressRatio >= 1) {
    return {
      orderedStations,
      originCode: first.code,
      destinationCode: last.code,
      direction,
      totalKm,
      currentLatitude: last.latitude,
      currentLongitude: last.longitude,
      headingDeg: computeMobileBearingDeg(
        prevToLast.latitude,
        prevToLast.longitude,
        last.latitude,
        last.longitude
      ),
      progressRatio: 1,
    };
  }

  const targetKm = Math.max(0, Math.min(totalKm, sim.currentKm || progressRatio * totalKm));
  for (let i = 0; i < orderedStations.length - 1; i++) {
    const a = orderedStations[i];
    const b = orderedStations[i + 1];
    const aDist = Math.abs(a.kmFromMumbai - first.kmFromMumbai);
    const bDist = Math.abs(b.kmFromMumbai - first.kmFromMumbai);
    const segLen = bDist - aDist;
    if (segLen <= 0) continue;
    if (targetKm <= bDist || i === orderedStations.length - 2) {
      const frac = Math.max(0, Math.min(1, (targetKm - aDist) / segLen));
      return {
        orderedStations,
        originCode: first.code,
        destinationCode: last.code,
        direction,
        totalKm,
        currentLatitude: Number((a.latitude + (b.latitude - a.latitude) * frac).toFixed(6)),
        currentLongitude: Number((a.longitude + (b.longitude - a.longitude) * frac).toFixed(6)),
        headingDeg: computeMobileBearingDeg(a.latitude, a.longitude, b.latitude, b.longitude),
        progressRatio,
      };
    }
  }

  return {
    orderedStations,
    originCode: first.code,
    destinationCode: last.code,
    direction,
    totalKm,
    currentLatitude: last.latitude,
    currentLongitude: last.longitude,
    headingDeg: computeMobileBearingDeg(
      prevToLast.latitude,
      prevToLast.longitude,
      last.latitude,
      last.longitude
    ),
    progressRatio,
  };
}

/**
 * Generates an articulated 3D Shinkansen/bullet-train consist GeoJSON around `(lat, lng)`
 * aligned along `headingDeg` from shared `@pravaha/contracts` geometry.
 */
export function buildOrientedBulletTrainGeoJson(
  lat: number,
  lng: number,
  headingDeg: number,
  scaleFactor = 1.25
) {
  return buildBulletTrain3dGeoJson(lat, lng, headingDeg, scaleFactor);
}
