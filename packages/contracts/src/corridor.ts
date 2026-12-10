import type { Direction, TrainPhase } from './enums.js';

/** Authoritative MAHSR corridor parameters shared across backend, web, and mobile. */
export const CORRIDOR_CONSTANTS = {
  corridorName: 'Mumbai–Ahmedabad High-Speed Rail (MAHSR)',
  brandName: 'PRAVAHA',
  totalDistanceKm: 508.2,
  minSegmentKm: 21,
  minDistanceRatio: 0.22,
  minStandardFareInr: 350,
  fareRoundingStepInr: 50,
  convenienceFeePerPaxInr: 45,
  gstRate: 0.05,
  totalCorridorStations: 12,
  maxPlatformCount: 6,
  headwayConflictMinutes: 25,
  approachProgressThreshold: 0.85,
  approachEtaThresholdMin: 12,
  boardingCloseProgressThreshold: 0.05,
  seatLockTtlMinutes: 5,
  maxPassengersPerBooking: 6,
  qrTicketPrefix: 'MAHSR1.',
  corridorGeometryMode: 'STATION_SEQUENCE_APPROXIMATE' as const,
  corridorGeometryNotice:
    'Simulated HSR Corridor aligned to the 12 verified station coordinates (NHSRCL right-of-way GIS survey data is proprietary).',
} as const;

export interface CorridorStationGeometry {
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
}

/** Canonical 12-station Mumbai–Ahmedabad High-Speed Rail sequence shared across backend, web, and mobile. */
export const MAHSR_CORRIDOR_STATIONS: readonly CorridorStationGeometry[] = [
  { code: 'MUM', name: 'Mumbai (BKC)', shortName: 'Mumbai BKC', city: 'Mumbai', state: 'Maharashtra', sequenceOrder: 1, kmFromMumbai: 0, latitude: 19.0653, longitude: 72.8681, isUnderground: true },
  { code: 'THN', name: 'Thane', shortName: 'Thane', city: 'Thane', state: 'Maharashtra', sequenceOrder: 2, kmFromMumbai: 21, latitude: 19.186, longitude: 73.0086, isUnderground: false },
  { code: 'VIR', name: 'Virar', shortName: 'Virar', city: 'Palghar', state: 'Maharashtra', sequenceOrder: 3, kmFromMumbai: 66, latitude: 19.4559, longitude: 72.8114, isUnderground: false },
  { code: 'BSR', name: 'Boisar', shortName: 'Boisar', city: 'Palghar', state: 'Maharashtra', sequenceOrder: 4, kmFromMumbai: 99, latitude: 19.8034, longitude: 72.7568, isUnderground: false },
  { code: 'VAP', name: 'Vapi', shortName: 'Vapi', city: 'Valsad', state: 'Gujarat', sequenceOrder: 5, kmFromMumbai: 167, latitude: 20.3717, longitude: 72.9056, isUnderground: false },
  { code: 'BLM', name: 'Bilimora', shortName: 'Bilimora', city: 'Navsari', state: 'Gujarat', sequenceOrder: 6, kmFromMumbai: 218, latitude: 20.7695, longitude: 72.9619, isUnderground: false },
  { code: 'SRT', name: 'Surat', shortName: 'Surat', city: 'Surat', state: 'Gujarat', sequenceOrder: 7, kmFromMumbai: 266, latitude: 21.1981, longitude: 72.8856, isUnderground: false },
  { code: 'BRC', name: 'Bharuch', shortName: 'Bharuch', city: 'Bharuch', state: 'Gujarat', sequenceOrder: 8, kmFromMumbai: 326, latitude: 21.7051, longitude: 72.9959, isUnderground: false },
  { code: 'VDD', name: 'Vadodara', shortName: 'Vadodara', city: 'Vadodara', state: 'Gujarat', sequenceOrder: 9, kmFromMumbai: 396, latitude: 22.3106, longitude: 73.1812, isUnderground: false },
  { code: 'AND', name: 'Anand', shortName: 'Anand', city: 'Anand', state: 'Gujarat', sequenceOrder: 10, kmFromMumbai: 438, latitude: 22.5645, longitude: 72.9289, isUnderground: false },
  { code: 'ADI', name: 'Ahmedabad', shortName: 'Ahmedabad', city: 'Ahmedabad', state: 'Gujarat', sequenceOrder: 11, kmFromMumbai: 499, latitude: 23.0268, longitude: 72.6008, isUnderground: false },
  { code: 'SBR', name: 'Sabarmati', shortName: 'Sabarmati', city: 'Ahmedabad', state: 'Gujarat', sequenceOrder: 12, kmFromMumbai: 508.2, latitude: 23.0772, longitude: 72.5838, isUnderground: false },
] as const;

export const MAHSR_CORRIDOR_BOUNDS: readonly [number, number, number, number] = [
  71.95, 18.75, 73.85, 23.35,
];

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function computeGeoBearingDeg(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  if (Math.abs(toLat - fromLat) < 1e-7 && Math.abs(toLng - fromLng) < 1e-7) return 0;
  const lat1 = fromLat * DEG_TO_RAD;
  const lat2 = toLat * DEG_TO_RAD;
  const dLon = (toLng - fromLng) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return Number((((Math.atan2(y, x) * RAD_TO_DEG) + 360) % 360).toFixed(2));
}

export function getOrderedCorridorSegment(
  originCode?: string,
  destinationCode?: string,
  direction?: Direction
): CorridorStationGeometry[] {
  const origIdx = originCode
    ? MAHSR_CORRIDOR_STATIONS.findIndex((s) => s.code === originCode)
    : -1;
  const destIdx = destinationCode
    ? MAHSR_CORRIDOR_STATIONS.findIndex((s) => s.code === destinationCode)
    : -1;
  if (origIdx !== -1 && destIdx !== -1) {
    const lo = Math.min(origIdx, destIdx);
    const hi = Math.max(origIdx, destIdx);
    const slice = MAHSR_CORRIDOR_STATIONS.slice(lo, hi + 1);
    return origIdx <= destIdx ? slice : [...slice].reverse();
  }
  return direction === 'SOUTHBOUND'
    ? [...MAHSR_CORRIDOR_STATIONS].reverse()
    : [...MAHSR_CORRIDOR_STATIONS];
}

function projectRotatedRectangle(
  centerLat: number,
  centerLng: number,
  headingDeg: number,
  forwardOffsetM: number,
  rightOffsetM: number,
  lengthM: number,
  widthM: number
): Array<[number, number]> {
  const rad = headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const mPerDegLat = 111320;
  const mPerDegLng = Math.max(10000, 111320 * Math.cos(centerLat * DEG_TO_RAD));

  const pt = (rM: number, fM: number): [number, number] => {
    const eastM = rM * cosH + fM * sinH;
    const northM = -rM * sinH + fM * cosH;
    return [centerLng + eastM / mPerDegLng, centerLat + northM / mPerDegLat];
  };

  const hL = lengthM / 2;
  const hW = widthM / 2;
  return [
    pt(rightOffsetM - hW, forwardOffsetM + hL),
    pt(rightOffsetM + hW, forwardOffsetM + hL),
    pt(rightOffsetM + hW, forwardOffsetM - hL),
    pt(rightOffsetM - hW, forwardOffsetM - hL),
    pt(rightOffsetM - hW, forwardOffsetM + hL),
  ];
}

export interface ExtrusionFeature {
  type: 'Feature';
  id: string;
  properties: {
    part: string;
    height: number;
    base: number;
    color: string;
  };
  geometry: {
    type: 'Polygon';
    coordinates: [Array<[number, number]>];
  };
}

/**
 * Generates an articulated 3D high-speed Shinkansen/bullet-train consist
 * (ground shadow, streamlined aerodynamic lead car + glass visor + 2 passenger coaches
 * + tail car + roof pods) aligned smoothly to `headingDeg`.
 */
export function buildBulletTrain3dGeoJson(
  lat: number,
  lng: number,
  headingDeg: number,
  scaleFactor = 1
): { type: 'FeatureCollection'; features: ExtrusionFeature[] } {
  const rad = headingDeg * DEG_TO_RAD;
  const sinH = Math.sin(rad);
  const cosH = Math.cos(rad);
  const mPerDegLat = 111320;
  const mPerDegLng = Math.max(10000, 111320 * Math.cos(lat * DEG_TO_RAD));

  const toLonLat = (rightM: number, forwardM: number): [number, number] => {
    const eastM = rightM * cosH + forwardM * sinH;
    const northM = -rightM * sinH + forwardM * cosH;
    return [lng + eastM / mPerDegLng, lat + northM / mPerDegLat];
  };

  const s = Math.max(0.35, Math.min(3.0, scaleFactor));
  const w = 460 * s;
  const carLen = 1350 * s;
  const gap = 160 * s;

  // Lead aerodynamic nose car (centered forward at +1.55 * carLen)
  const noseFront = 2.45 * carLen;
  const noseBack = 1.15 * carLen;
  const noseRing: Array<[number, number]> = [
    toLonLat(0, noseFront),
    toLonLat(w * 0.44, noseFront - carLen * 0.34),
    toLonLat(w * 0.5, noseBack),
    toLonLat(-w * 0.5, noseBack),
    toLonLat(-w * 0.44, noseFront - carLen * 0.34),
    toLonLat(0, noseFront),
  ];

  // Cockpit glass visor
  const visorRing: Array<[number, number]> = [
    toLonLat(0, noseFront - carLen * 0.14),
    toLonLat(w * 0.3, noseFront - carLen * 0.42),
    toLonLat(w * 0.32, noseFront - carLen * 0.68),
    toLonLat(-w * 0.32, noseFront - carLen * 0.68),
    toLonLat(-w * 0.3, noseFront - carLen * 0.42),
    toLonLat(0, noseFront - carLen * 0.14),
  ];

  const features: ExtrusionFeature[] = [
    {
      type: 'Feature',
      id: 'train-lead-hull',
      properties: { part: 'lead-hull', base: 40, height: 620 * s, color: '#F8FAFC' },
      geometry: { type: 'Polygon', coordinates: [noseRing] },
    },
    {
      type: 'Feature',
      id: 'train-shadow',
      properties: { part: 'shadow', base: 0, height: 15, color: '#0F172A' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          projectRotatedRectangle(lat - 0.002 * s, lng + 0.002 * s, headingDeg, 0.15 * carLen, 0, 4.4 * carLen, w * 1.35),
        ],
      },
    },
    {
      type: 'Feature',
      id: 'train-lead-visor',
      properties: { part: 'visor', base: 480 * s, height: 760 * s, color: '#0284C7' },
      geometry: { type: 'Polygon', coordinates: [visorRing] },
    },
  ];

  // Two middle articulated coaches + tail coach
  const coachCenters = [0.35 * carLen, -0.78 * carLen, -1.9 * carLen];
  coachCenters.forEach((fOffset, idx) => {
    const coachLen = carLen - gap;
    features.push({
      type: 'Feature',
      id: `train-coach-${idx}-lower`,
      properties: { part: 'coach-skirt', base: 40, height: 260 * s, color: '#1E3A8A' },
      geometry: {
        type: 'Polygon',
        coordinates: [projectRotatedRectangle(lat, lng, headingDeg, fOffset, 0, coachLen, w * 1.02)],
      },
    });
    features.push({
      type: 'Feature',
      id: `train-coach-${idx}-body`,
      properties: { part: 'coach-body', base: 260 * s, height: 660 * s, color: '#F8FAFC' },
      geometry: {
        type: 'Polygon',
        coordinates: [projectRotatedRectangle(lat, lng, headingDeg, fOffset, 0, coachLen * 0.96, w * 0.92)],
      },
    });
    features.push({
      type: 'Feature',
      id: `train-coach-${idx}-stripe`,
      properties: { part: 'coach-roof', base: 660 * s, height: 740 * s, color: idx === 0 ? '#F59E0B' : '#333399' },
      geometry: {
        type: 'Polygon',
        coordinates: [projectRotatedRectangle(lat, lng, headingDeg, fOffset, 0, coachLen * 0.72, w * 0.42)],
      },
    });
  });

  return { type: 'FeatureCollection', features };
}

/** Generates subtle 3D architectural station terminal roofs at verified MAHSR stations. */
export function buildStationTerminals3dGeoJson(
  stations: ReadonlyArray<{ code: string; latitude: number; longitude: number; isUnderground?: boolean }> = MAHSR_CORRIDOR_STATIONS
): { type: 'FeatureCollection'; features: ExtrusionFeature[] } {
  const features: ExtrusionFeature[] = [];
  stations.forEach((st, idx) => {
    const isEndpoint = idx === 0 || idx === stations.length - 1;
    const prev = stations[Math.max(0, idx - 1)];
    const next = stations[Math.min(stations.length - 1, idx + 1)];
    const hdg = computeGeoBearingDeg(prev.latitude, prev.longitude, next.latitude, next.longitude);
    const len = isEndpoint ? 1900 : 1200;
    const width = isEndpoint ? 750 : 480;

    features.push({
      type: 'Feature',
      id: `station-concourse-${st.code}`,
      properties: {
        part: 'concourse',
        base: 0,
        height: isEndpoint ? 420 : 280,
        color: idx === 0 ? '#059669' : isEndpoint ? '#DC2626' : '#334155',
      },
      geometry: {
        type: 'Polygon',
        coordinates: [projectRotatedRectangle(st.latitude, st.longitude, hdg, 0, 0, len, width)],
      },
    });
  });
  return { type: 'FeatureCollection', features };
}

export const COACH_ORDER = ['B1', 'E1', 'E2', 'C1', 'C2', 'C3'] as const;

export const TRAIN_PHASES: readonly TrainPhase[] = [
  'SCHEDULED',
  'BOARDING',
  'EN_ROUTE',
  'APPROACHING',
  'ARRIVED',
] as const;

export const SIMULATOR_SPEED_PRESETS = [1, 10, 30, 60, 120, 240, 600] as const;

export const SIMULATOR_BOUNDS = {
  minSpeedMultiplier: 1,
  maxSpeedMultiplier: 600,
  minDelayMinutes: 1,
  maxDelayMinutes: 180,
  minAdvanceMinutes: 0.1,
  maxAdvanceMinutes: 300,
} as const;
