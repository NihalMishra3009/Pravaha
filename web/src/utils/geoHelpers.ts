import {
  computeGeoBearingDeg,
  CORRIDOR_CONSTANTS,
  getOrderedCorridorSegment,
  MAHSR_CORRIDOR_STATIONS,
} from '@pravaha/contracts';
import { OpsTrainSummary, Station } from '../types/operations';

export { CORRIDOR_CONSTANTS, MAHSR_CORRIDOR_STATIONS };

export function computeWebBearingDeg(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  return computeGeoBearingDeg(fromLat, fromLng, toLat, toLng);
}

export function getOrderedStationsForDirection(
  stations: Station[],
  direction: 'NORTHBOUND' | 'SOUTHBOUND',
  originCode?: string,
  destinationCode?: string
): Station[] {
  const sourceStations: Station[] =
    stations.length >= 2
      ? [...stations]
          .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
      : MAHSR_CORRIDOR_STATIONS.map((s) => ({
          id: s.sequenceOrder,
          code: s.code,
          name: s.name,
          shortName: s.shortName,
          city: s.city,
          state: s.state,
          sequenceOrder: s.sequenceOrder,
          kmFromMumbai: s.kmFromMumbai,
          isUnderground: s.isUnderground,
          latitude: s.latitude,
          longitude: s.longitude,
          platformCount: 4,
          defaultBoardingGatePrefix: `G-${s.code}`,
          tagline: '',
        }));

  const origIdx = originCode ? sourceStations.findIndex((s) => s.code === originCode) : -1;
  const destIdx = destinationCode
    ? sourceStations.findIndex((s) => s.code === destinationCode)
    : -1;

  if (origIdx !== -1 && destIdx !== -1) {
    const lo = Math.min(origIdx, destIdx);
    const hi = Math.max(origIdx, destIdx);
    const slice = sourceStations.slice(lo, hi + 1);
    return origIdx <= destIdx ? slice : [...slice].reverse();
  }

  return direction === 'SOUTHBOUND' ? [...sourceStations].reverse() : sourceStations;
}

export interface ResolvedTrainMarker {
  scheduleId: number;
  trainRunId?: number;
  trainNumber: string;
  trainName: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  lat: number;
  lng: number;
  headingDeg: number;
  phase: OpsTrainSummary['simulation']['phase'];
  progressRatio: number;
  currentSpeedKmh: number;
  delayMinutes: number;
  currentStationCode: string | null;
  nextStationCode: string | null;
  etaDestinationMin: number;
  originCode: string;
  destinationCode: string;
  isSimulated: boolean;
  isRunning: boolean;
}

export function resolveTrainMarker(
  train: OpsTrainSummary,
  stations: Station[]
): ResolvedTrainMarker | null {
  const sim = train.simulation;
  if (
    typeof sim.currentLatitude === 'number' &&
    typeof sim.currentLongitude === 'number' &&
    Number.isFinite(sim.currentLatitude) &&
    Number.isFinite(sim.currentLongitude)
  ) {
    return {
      scheduleId: train.scheduleId,
      trainRunId: sim.trainRunId ?? train.trainRunId,
      trainNumber: train.trainNumber,
      trainName: train.trainName,
      direction: sim.direction ?? train.direction,
      lat: sim.currentLatitude,
      lng: sim.currentLongitude,
      headingDeg:
        typeof sim.headingDeg === 'number'
          ? sim.headingDeg
          : (sim.direction ?? train.direction) === 'SOUTHBOUND'
            ? 176
            : 356,
      phase: sim.phase,
      progressRatio: sim.progressRatio,
      currentSpeedKmh: sim.currentSpeedKmh,
      delayMinutes: sim.delayMinutes,
      currentStationCode: sim.currentStationCode,
      nextStationCode: sim.nextStationCode,
      etaDestinationMin: sim.etaDestinationMin,
      originCode: sim.originCode ?? train.originCode,
      destinationCode: sim.destinationCode ?? train.destinationCode,
      isSimulated: sim.isSimulated ?? true,
      isRunning: Boolean(sim.isRunning),
    };
  }

  const ordered = getOrderedStationsForDirection(
    stations,
    train.direction,
    train.originCode,
    train.destinationCode
  );
  if (ordered.length < 2) return null;

  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const totalKm = Math.max(1, Math.abs(last.kmFromMumbai - first.kmFromMumbai));
  const ratio = Math.max(0, Math.min(1, sim.progressRatio || 0));

  if (sim.phase === 'ARRIVED' || ratio >= 1) {
    const prev = ordered[ordered.length - 2];
    return {
      scheduleId: train.scheduleId,
      trainRunId: sim.trainRunId ?? train.trainRunId,
      trainNumber: train.trainNumber,
      trainName: train.trainName,
      direction: train.direction,
      lat: last.latitude,
      lng: last.longitude,
      headingDeg: computeWebBearingDeg(prev.latitude, prev.longitude, last.latitude, last.longitude),
      phase: sim.phase,
      progressRatio: 1,
      currentSpeedKmh: 0,
      delayMinutes: sim.delayMinutes,
      currentStationCode: sim.currentStationCode,
      nextStationCode: sim.nextStationCode,
      etaDestinationMin: 0,
      originCode: train.originCode,
      destinationCode: train.destinationCode,
      isSimulated: sim.isSimulated ?? true,
      isRunning: false,
    };
  }

  const targetKm = Math.max(0, Math.min(totalKm, sim.currentKm || ratio * totalKm));
  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const aDist = Math.abs(a.kmFromMumbai - first.kmFromMumbai);
    const bDist = Math.abs(b.kmFromMumbai - first.kmFromMumbai);
    const segLen = bDist - aDist;
    if (segLen <= 0) continue;
    if (targetKm <= bDist || i === ordered.length - 2) {
      const frac = Math.max(0, Math.min(1, (targetKm - aDist) / segLen));
      return {
        scheduleId: train.scheduleId,
        trainRunId: sim.trainRunId ?? train.trainRunId,
        trainNumber: train.trainNumber,
        trainName: train.trainName,
        direction: train.direction,
        lat: Number((a.latitude + (b.latitude - a.latitude) * frac).toFixed(6)),
        lng: Number((a.longitude + (b.longitude - a.longitude) * frac).toFixed(6)),
        headingDeg: computeWebBearingDeg(a.latitude, a.longitude, b.latitude, b.longitude),
        phase: sim.phase,
        progressRatio: sim.progressRatio,
        currentSpeedKmh: sim.currentSpeedKmh,
        delayMinutes: sim.delayMinutes,
        currentStationCode: sim.currentStationCode,
        nextStationCode: sim.nextStationCode,
        etaDestinationMin: sim.etaDestinationMin,
        originCode: train.originCode,
        destinationCode: train.destinationCode,
        isSimulated: sim.isSimulated ?? true,
        isRunning: Boolean(sim.isRunning),
      };
    }
  }

  return null;
}

export function buildCorridorGeoJson(stations: Station[]): GeoJSON.FeatureCollection {
  const ordered =
    stations.length >= 2
      ? [...stations]
          .filter((s) => Number.isFinite(s.latitude) && Number.isFinite(s.longitude))
          .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
      : getOrderedCorridorSegment();

  return {
    type: 'FeatureCollection',
    features:
      ordered.length >= 2
        ? [
            {
              type: 'Feature',
              properties: { role: 'corridor' },
              geometry: {
                type: 'LineString',
                coordinates: ordered.map((s) => [s.longitude, s.latitude]),
              },
            },
          ]
        : [],
  };
}
