import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildDigitalTwinBulletTrain3dGeoJson,
  evaluateRoutePositionAndTransform,
  splitCorridorRouteAtTrain,
  toStationPointsGeoJson,
} from '@pravaha/contracts';
import { reconcileRunSimulation } from '../services/clockSync';
import {
  buildOrderedCorridorRoute,
  buildOrientedBulletTrainGeoJson,
  resolveMobileLiveGeo,
} from '../services/corridorGeoMath';
import type { BookingDetail, SimulationStateSnapshot, Station } from '../types/models';

const TEST_STATIONS: Station[] = [
  {
    id: 1,
    code: 'MUM',
    name: 'Mumbai BKC',
    shortName: 'BKC',
    city: 'Mumbai',
    state: 'MH',
    sequenceOrder: 1,
    kmFromMumbai: 0,
    isUnderground: true,
    latitude: 19.0653,
    longitude: 72.8681,
    platformCount: 6,
    defaultBoardingGatePrefix: 'G-BKC',
    tagline: '',
    parkingInfo: { levels: '', evChargingBays: 0, accessibleSpaces: 0, pickupZone: '' },
    taxiInfo: { bayLocation: '', appCabPickup: '', metroLink: '' },
    facilities: [],
    accessibilityNotes: '',
  },
  {
    id: 7,
    code: 'SRT',
    name: 'Surat',
    shortName: 'Surat',
    city: 'Surat',
    state: 'GJ',
    sequenceOrder: 7,
    kmFromMumbai: 266,
    isUnderground: false,
    latitude: 21.1981,
    longitude: 72.8856,
    platformCount: 4,
    defaultBoardingGatePrefix: 'G-SRT',
    tagline: '',
    parkingInfo: { levels: '', evChargingBays: 0, accessibleSpaces: 0, pickupZone: '' },
    taxiInfo: { bayLocation: '', appCabPickup: '', metroLink: '' },
    facilities: [],
    accessibilityNotes: '',
  },
  {
    id: 12,
    code: 'SBR',
    name: 'Sabarmati',
    shortName: 'Sabarmati',
    city: 'Ahmedabad',
    state: 'GJ',
    sequenceOrder: 12,
    kmFromMumbai: 508.2,
    isUnderground: false,
    latitude: 23.0772,
    longitude: 72.5838,
    platformCount: 6,
    defaultBoardingGatePrefix: 'G-SBR',
    tagline: '',
    parkingInfo: { levels: '', evChargingBays: 0, accessibleSpaces: 0, pickupZone: '' },
    taxiInfo: { bayLocation: '', appCabPickup: '', metroLink: '' },
    facilities: [],
    accessibilityNotes: '',
  },
];

function makeBooking(direction: 'NORTHBOUND' | 'SOUTHBOUND' = 'NORTHBOUND'): BookingDetail {
  return {
    id: 'bk-1',
    bookingRef: 'MHGEO1',
    userId: 'user-1',
    scheduleId: direction === 'NORTHBOUND' ? 1 : 2,
    trainRunId: direction === 'NORTHBOUND' ? 301 : 302,
    trainId: 1,
    trainNumber: direction === 'NORTHBOUND' ? '89101' : '89102',
    trainName: 'Pravaha Rapid',
    serviceType: 'EXPRESS_SHUTTLE',
    direction,
    travelDate: '2026-12-10',
    origin: {
      code: direction === 'NORTHBOUND' ? 'MUM' : 'SBR',
      name: direction === 'NORTHBOUND' ? 'Mumbai BKC' : 'Sabarmati',
      city: direction === 'NORTHBOUND' ? 'Mumbai' : 'Ahmedabad',
      departureTime: '06:00',
    },
    destination: {
      code: direction === 'NORTHBOUND' ? 'SBR' : 'MUM',
      name: direction === 'NORTHBOUND' ? 'Sabarmati' : 'Mumbai BKC',
      city: direction === 'NORTHBOUND' ? 'Ahmedabad' : 'Mumbai',
      arrivalTime: '08:07',
    },
    durationMinutes: 127,
    coachClass: 'STANDARD',
    journeyState: 'ONBOARD',
    totalFareInr: 1800,
    fareBreakdown: { baseFareTotal: 1700, convenienceFee: 20, gstInr: 80, totalFareInr: 1800 },
    assignedPlatform: 1,
    boardingGate: 'G-BKC-1',
    boardingStatus: 'COMPLETED',
    paymentStatus: 'PAID',
    assistanceRequested: false,
    assistanceNote: null,
    createdAt: '2026-12-10T05:00:00.000Z',
    updatedAt: '2026-12-10T06:10:00.000Z',
    passengers: [],
    ticket: null,
    journeyHistory: [],
    simulation: null,
  };
}

function makeSim(overrides?: Partial<SimulationStateSnapshot>): SimulationStateSnapshot {
  return {
    trainRunId: 301,
    runDate: '2026-12-10',
    runMode: 'LIVE',
    scheduleId: 1,
    trainId: 1,
    trainNumber: '89101',
    trainName: 'Pravaha Rapid',
    isRunning: true,
    speedMultiplier: 60,
    elapsedSimMinutes: 40,
    progressRatio: 0.35,
    currentKm: 180,
    currentSpeedKmh: 305,
    currentStationCode: 'SRT',
    nextStationCode: 'SBR',
    etaNextStationMin: 12,
    etaDestinationMin: 87,
    delayMinutes: 0,
    activePlatform: 1,
    boardingStatus: 'COMPLETED',
    phase: 'EN_ROUTE',
    eventSeq: 200,
    updatedAt: '2026-12-10T06:40:00.000Z',
    ...overrides,
  };
}

describe('Mobile 3D Geo Map, Reverse Corridors & EventSeq Sync', () => {
  it('resolves authoritative geo coordinates & directional headings across NB and SB routes', () => {
    const nbGeo = resolveMobileLiveGeo(
      makeBooking('NORTHBOUND'),
      makeSim({
        currentLatitude: 20.5,
        currentLongitude: 72.9,
        headingDeg: 356.1,
      }),
      TEST_STATIONS
    );
    assert.equal(nbGeo.currentLatitude, 20.5);
    assert.equal(nbGeo.headingDeg, 356.1);

    const sbRoute = buildOrderedCorridorRoute(TEST_STATIONS, 'SBR', 'MUM', 'SOUTHBOUND');
    assert.deepEqual(sbRoute.map((s) => s.code), ['SBR', 'SRT', 'MUM']);

    const arrivedGeo = resolveMobileLiveGeo(
      makeBooking('NORTHBOUND'),
      makeSim({ phase: 'ARRIVED', progressRatio: 1, currentKm: 508.2, currentSpeedKmh: 0 }),
      TEST_STATIONS
    );
    assert.equal(arrivedGeo.currentLatitude, 23.0772);
    assert.equal(arrivedGeo.currentLongitude, 72.5838);
  });

  it('builds valid oriented 3D bullet train polygons aligned with travel bearing', () => {
    const north = buildOrientedBulletTrainGeoJson(21.1981, 72.8856, 356);
    const south = buildOrientedBulletTrainGeoJson(21.1981, 72.8856, 176);
    assert.ok(north.features.length >= 6);
    const northNoseLat = north.features[0].geometry.coordinates[0][0][1];
    const southNoseLat = south.features[0].geometry.coordinates[0][0][1];
    assert.ok(northNoseLat > 21.1981, 'Northbound nose tip must point north of center');
    assert.ok(southNoseLat < 21.1981, 'Southbound nose tip must point south of center');
  });

  it('enforces eventSeq monotonicity and ARRIVED state lock in reconcileRunSimulation', () => {
    const latest = makeSim({ eventSeq: 500, phase: 'ARRIVED', progressRatio: 1, elapsedSimMinutes: 127 });
    const delayedStalePacket = makeSim({ eventSeq: 498, phase: 'EN_ROUTE', progressRatio: 0.8, elapsedSimMinutes: 90, updatedAt: '2026-12-10T06:45:00.000Z' });
    const kept = reconcileRunSimulation(latest, delayedStalePacket, 301);
    assert.equal(kept?.phase, 'ARRIVED');
    assert.equal(kept?.eventSeq, 500);
  });

  it('preserves surrounding LiveJourneyScreen cards and uses shared dark 3D Digital Twin MapLibre setup', () => {
    const liveSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/screens/LiveJourneyScreen.tsx'),
      'utf8'
    );
    assert.equal(liveSrc.includes('<LiveJourneyGeoMap'), true);
    assert.equal(liveSrc.includes('styles.metricsGrid'), true);
    assert.equal(liveSrc.includes('renderIntelligenceCards'), true);

    const mapSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/LiveJourneyGeoMap.tsx'),
      'utf8'
    );
    assert.equal(mapSrc.includes('buildDarkDigitalTwinMapStyle'), true);
    assert.equal(mapSrc.includes('buildCorridor3dInfrastructureGeoJson'), true);
    assert.equal(mapSrc.includes('AnimatedBulletTrainLayer = memo'), true);
    assert.equal(mapSrc.includes('trainCalloutCard'), true);

    const ctxSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/context/AppContext.tsx'),
      'utf8'
    );
    assert.equal(ctxSrc.includes("env.eventType === 'PASSENGER_BOARDED'"), true);
    assert.equal(ctxSrc.includes('setJustBoardedBookingId(boardedBookingId)'), true);
  });

  it('splits completed vs remaining route segments and enables station focus', () => {
    const stationsGeo = toStationPointsGeoJson(undefined, 'MUM', 'SBR');
    assert.equal(stationsGeo.features.length, 12);
    assert.equal(stationsGeo.features[0].geometry.type, 'Point');

    const split = splitCorridorRouteAtTrain({
      stations: TEST_STATIONS,
      currentLatitude: 21.1981,
      currentLongitude: 72.8856,
      progressRatio: 0.52,
      phase: 'EN_ROUTE',
    });
    assert.equal(split.completed.features.length, 1);
    assert.equal(split.remaining.features.length, 1);

    const mapSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/LiveJourneyGeoMap.tsx'),
      'utf8'
    );
    assert.equal(mapSrc.includes('mahsr-completed-src'), true);
    assert.equal(mapSrc.includes('mahsr-remaining-src'), true);
    assert.equal(mapSrc.includes('handleStationPress'), true);
    assert.equal(mapSrc.includes('handleSideTrain'), true);

    const bendCoords: Array<[number, number]> = [
      [72.8681, 19.0653],
      [72.8856, 21.1981],
      [72.5838, 23.0772],
    ];
    const front = evaluateRoutePositionAndTransform(bendCoords, 0.529, 2000);
    const rear = evaluateRoutePositionAndTransform(bendCoords, 0.529, -2000);
    assert.ok(front.segmentIndex > rear.segmentIndex);
    assert.ok(front.headingDeg !== rear.headingDeg);
    const consist = buildDigitalTwinBulletTrain3dGeoJson(front.latitude, front.longitude, front.headingDeg, 14, bendCoords, 0.531);
    assert.ok(consist.features.length >= 12);
  });
});
