import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDigitalTwinBulletTrain3dGeoJson,
  buildRailwayRoute,
  evaluateRoutePositionAndTransform,
  splitCorridorRouteAtTrain,
  toSimulationState,
  toTrainPositionGeoJsonPoint,
} from '@pravaha/contracts';
import type { OpsTrainSummary, Station } from '../types/operations';
import {
  buildCorridorGeoJson,
  computeWebBearingDeg,
  getOrderedStationsForDirection,
  resolveTrainMarker,
} from '../utils/geoHelpers';

const SAMPLE_STATIONS: Station[] = [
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
  },
];

function makeTrain(overrides?: Partial<OpsTrainSummary>): OpsTrainSummary {
  return {
    scheduleId: 1,
    trainId: 1,
    trainNumber: '89101',
    trainName: 'Vande Bullet',
    serviceType: 'EXPRESS_SHUTTLE',
    direction: 'NORTHBOUND',
    departureTime: '06:00',
    arrivalTime: '08:07',
    durationMinutes: 127,
    originCode: 'MUM',
    originName: 'Mumbai BKC',
    destinationCode: 'SBR',
    destinationName: 'Sabarmati',
    assignedPlatform: 1,
    boardingGate: 'G-BKC-1',
    simulation: {
      trainRunId: 50,
      runDate: '2026-12-10',
      runMode: 'LIVE',
      scheduleId: 1,
      trainId: 1,
      trainNumber: '89101',
      trainName: 'Vande Bullet',
      isRunning: true,
      speedMultiplier: 60,
      progressRatio: 0.5,
      currentKm: 254.1,
      currentSpeedKmh: 300,
      currentStationCode: 'SRT',
      nextStationCode: 'SBR',
      etaNextStationMin: 4,
      etaDestinationMin: 60,
      delayMinutes: 0,
      activePlatform: 1,
      boardingStatus: 'COMPLETED',
      phase: 'EN_ROUTE',
      updatedAt: '2026-12-10T07:00:00.000Z',
    },
    ...overrides,
  };
}

describe('Web Geographical Map & Multi-Run Telemetry Helpers', () => {
  it('builds authoritative corridor LineString GeoJSON in sequenceOrder', () => {
    const fc = buildCorridorGeoJson(SAMPLE_STATIONS);
    assert.equal(fc.features.length, 1);
    assert.equal(fc.features[0].geometry.type, 'LineString');
    if (fc.features[0].geometry.type === 'LineString') {
      assert.deepEqual(fc.features[0].geometry.coordinates[0], [72.8681, 19.0653]);
      assert.deepEqual(fc.features[0].geometry.coordinates[2], [72.5838, 23.0772]);
    }
  });

  it('orders stations properly for NORTHBOUND vs SOUTHBOUND runs', () => {
    const nb = getOrderedStationsForDirection(SAMPLE_STATIONS, 'NORTHBOUND', 'MUM', 'SBR');
    const sb = getOrderedStationsForDirection(SAMPLE_STATIONS, 'SOUTHBOUND', 'SBR', 'MUM');
    assert.deepEqual(nb.map((s) => s.code), ['MUM', 'SRT', 'SBR']);
    assert.deepEqual(sb.map((s) => s.code), ['SBR', 'SRT', 'MUM']);
    const bearingNb = computeWebBearingDeg(19.0653, 72.8681, 23.0772, 72.5838);
    const bearingSb = computeWebBearingDeg(23.0772, 72.5838, 19.0653, 72.8681);
    assert.ok(bearingNb > 330);
    assert.ok(bearingSb > 150 && bearingSb < 200);
  });

  it('prefers backend currentLatitude/currentLongitude and locks ARRIVED at destination', () => {
    const backendTrain = makeTrain({
      simulation: {
        ...makeTrain().simulation,
        currentLatitude: 21.1981,
        currentLongitude: 72.8856,
        headingDeg: 356.2,
      },
    });
    const mBackend = resolveTrainMarker(backendTrain, SAMPLE_STATIONS)!;
    assert.equal(mBackend.lat, 21.1981);
    assert.equal(mBackend.lng, 72.8856);
    assert.equal(mBackend.headingDeg, 356.2);

    const arrivedTrain = makeTrain({
      simulation: {
        ...makeTrain().simulation,
        phase: 'ARRIVED',
        progressRatio: 1,
        currentKm: 508.2,
        currentSpeedKmh: 0,
      },
    });
    const mArrived = resolveTrainMarker(arrivedTrain, SAMPLE_STATIONS)!;
    assert.equal(mArrived.lat, 23.0772);
    assert.equal(mArrived.lng, 72.5838);
  });

  it('isolates multiple active runs independently by scheduleId and trainRunId', () => {
    const train1 = makeTrain({
      scheduleId: 1,
      trainNumber: '89101',
      direction: 'NORTHBOUND',
      simulation: {
        ...makeTrain().simulation,
        trainRunId: 50,
        currentLatitude: 21.1981,
        currentLongitude: 72.8856,
        headingDeg: 356,
      },
    });
    const train2 = makeTrain({
      scheduleId: 2,
      trainNumber: '89102',
      direction: 'SOUTHBOUND',
      originCode: 'SBR',
      destinationCode: 'MUM',
      simulation: {
        ...makeTrain().simulation,
        scheduleId: 2,
        trainRunId: 51,
        trainNumber: '89102',
        direction: 'SOUTHBOUND',
        currentLatitude: 22.3106,
        currentLongitude: 73.1812,
        headingDeg: 176,
      },
    });
    const m1 = resolveTrainMarker(train1, SAMPLE_STATIONS)!;
    const m2 = resolveTrainMarker(train2, SAMPLE_STATIONS)!;
    assert.equal(m1.trainRunId, 50);
    assert.equal(m2.trainRunId, 51);
    assert.ok(m1.lat !== m2.lat);
    assert.ok(Math.abs(m1.headingDeg - m2.headingDeg) > 120);
  });

  it('splits completed vs remaining route cleanly and builds shared geospatial entities', () => {
    const route = buildRailwayRoute(SAMPLE_STATIONS, { direction: 'NORTHBOUND' });
    assert.equal(route.tracks.length, 2);
    assert.deepEqual(route.geometry.coordinates[0], [72.8681, 19.0653]);

    const midSplit = splitCorridorRouteAtTrain({
      stations: SAMPLE_STATIONS,
      currentLatitude: 20.1317,
      currentLongitude: 72.8768,
      progressRatio: 0.25,
      phase: 'EN_ROUTE',
    });
    assert.equal(midSplit.completed.features.length, 1);
    assert.equal(midSplit.remaining.features.length, 1);

    const arrivedSplit = splitCorridorRouteAtTrain({
      stations: SAMPLE_STATIONS,
      progressRatio: 1,
      phase: 'ARRIVED',
    });
    assert.equal(arrivedSplit.completed.features.length, 1);
    assert.equal(arrivedSplit.remaining.features.length, 0);

    const train = makeTrain({
      simulation: {
        ...makeTrain().simulation,
        currentLatitude: 21.1981,
        currentLongitude: 72.8856,
        headingDeg: 356,
      },
    });
    const simPayload = {
      ...train.simulation,
      trainRunId: 50,
      runDate: '2026-12-10',
      runMode: 'LIVE' as const,
      telemetrySource: 'VIRTUAL_ENGINE' as const,
      isSimulated: true,
      scheduleId: 1,
      trainId: 1,
      trainNumber: '89101',
      trainName: 'Vande Bullet',
      elapsedSimMinutes: 64,
      stops: undefined,
    };
    const pt = toTrainPositionGeoJsonPoint(simPayload);
    assert.deepEqual(pt?.geometry.coordinates, [72.8856, 21.1981]);

    const simState = toSimulationState(simPayload);
    assert.equal(simState.train.trainNumber, '89101');
    assert.deepEqual(simState.position.location.coordinates, [72.8856, 21.1981]);

    const curvedCoords: Array<[number, number]> = [
      [72.8681, 19.0653],
      [72.8856, 21.1981],
      [72.5838, 23.0772],
    ];
    const leadSample = evaluateRoutePositionAndTransform(curvedCoords, 0.529, 2000);
    const tailSample = evaluateRoutePositionAndTransform(curvedCoords, 0.529, -2000);
    assert.ok(leadSample.segmentIndex > tailSample.segmentIndex);
    assert.ok(leadSample.headingDeg !== tailSample.headingDeg);

    const holoConsist = buildDigitalTwinBulletTrain3dGeoJson(
      leadSample.latitude,
      leadSample.longitude,
      leadSample.headingDeg,
      14.2,
      curvedCoords,
      0.531
    );
    assert.ok(holoConsist.features.some((f) => f.properties.part === 'holo-aura'));
    assert.ok(holoConsist.features.some((f) => f.properties.part === 'lead-hull'));
  });
});
