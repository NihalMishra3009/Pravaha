import type { StationNavigationRouteResponse } from '@pravaha/contracts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  BKC_EXTERIOR_LANDMARKS,
  BKC_MASTER_PLAN_ASPECT_RATIO,
  BKC_MASTER_PLAN_HEIGHT,
  BKC_MASTER_PLAN_WIDTH,
  BKC_SCHEMATIC_INDOOR_LAYOUT,
  buildBkcRouteSegments,
  buildBkcWayfindingSteps,
  getStepVisualState,
  resolveCoachX,
  resolvePlatformY,
  stepIndexForBackendCheckpoint,
} from '../services/bkcMasterPlanConfig';

describe('BKC Terminal Master Plan & Synchronized Interactive Wayfinding', () => {
  it('bundles the actual supplied BKC terminal master-plan asset cleanly with exact aspect bounds', () => {
    const assetPath = path.resolve(
      __dirname,
      '../../assets/images/pravaha-bkc-terminal-master-plan.png'
    );
    assert.ok(fs.existsSync(assetPath), 'Expected BKC master-plan PNG in mobile/assets/images');
    assert.ok(BKC_MASTER_PLAN_WIDTH === 1122 && BKC_MASTER_PLAN_HEIGHT === 1402);
    assert.ok(Math.abs(BKC_MASTER_PLAN_ASPECT_RATIO - 1122 / 1402) < 1e-6);
  });

  it('defines verified BKC exterior landmarks cleanly within master-plan bounds and marks indoor coordinates schematic', () => {
    const names = BKC_EXTERIOR_LANDMARKS.map((l) => l.label);
    for (const expected of [
      'North Station Entrance',
      'South Station Entrance',
      'Drop-off Lane',
      'Taxi Bay',
      'Bus Bay',
      'BKC Road North',
      'BKC Road South',
      'BKC Central Park',
      'Station Building',
      'Pedestrian Skywalk',
    ]) {
      assert.ok(names.includes(expected), `Missing landmark: ${expected}`);
    }

    for (const lm of BKC_EXTERIOR_LANDMARKS) {
      assert.ok(lm.x >= 0 && lm.x <= BKC_MASTER_PLAN_WIDTH);
      assert.ok(lm.y >= 0 && lm.y <= BKC_MASTER_PLAN_HEIGHT);
    }

    assert.equal(BKC_SCHEMATIC_INDOOR_LAYOUT.isSchematicIndoorProjection, true);
  });

  it('builds 8 synchronized wayfinding steps using actual booking platform, gate, coach, and seat', () => {
    const steps = buildBkcWayfindingSteps({
      entranceChoice: 'NORTH',
      stepFreeOnly: false,
      platformNumber: 2,
      gateCode: 'G-BKC-2',
      coachCode: 'E1',
      seatNumber: '12A',
    });

    assert.equal(steps.length, 8);
    assert.deepEqual(
      steps.map((s) => s.shortLabel),
      ['Entrance', 'Security Check', 'QR Check', 'Lounge', 'Gate', 'Platform', 'Coach', 'Seat / Board']
    );

    assert.equal(steps[0].isSchematicIndoor, false);
    assert.ok(steps[4].title.includes('G-BKC-2'));
    assert.ok(steps[5].title.includes('Platform 2'));
    assert.equal(steps[5].y, resolvePlatformY(2));
    assert.ok(steps[6].title.includes('Coach E1'));
    assert.equal(steps[6].x, resolveCoachX('E1'));
    assert.ok(steps[7].title.includes('12A'));
  });

  it('synchronizes completed, current, upcoming, restricted, and accessible lift route segments', () => {
    const blockedRoute = {
      stationCode: 'MUM',
      stationName: 'Mumbai (BKC)',
      isUnderground: true,
      isIllustrativeLayout: true,
      reachable: true,
      reroutedDueToClosure: true,
      closedEdgesEncountered: ['WAITING_LOUNGE -> GATE_1'],
      resolvedPlatform: 1,
      resolvedGate: 'G-BKC-1',
      resolvedCoach: 'C1',
      stepFreeApplied: true,
      wheelchairApplied: false,
      fromNodeCode: 'ACCESSIBLE_ENTRANCE',
      toNodeCode: 'COACH_1_C1',
      totalDistanceMeters: 310,
      totalWalkSeconds: 260,
      totalWalkMinutes: 4.3,
      elevatorTransfers: 1,
      instructions: [],
      geometry: [],
      nodes: [],
      edges: [
        {
          id: 9,
          edgeCode: 'E-LOUNGE-CLOSED',
          fromNodeId: 3,
          toNodeId: 4,
          fromNodeCode: 'WAITING_LOUNGE',
          toNodeCode: 'GATE_1',
          distanceMeters: 40,
          traversalSeconds: 30,
          direction: 'BIDIRECTIONAL',
          transitionType: 'WALKWAY',
          isStepFree: true,
          isWheelchairAccessible: true,
          isTactileGuided: false,
          isOperational: false,
          isTemporarilyClosed: true,
          closureReason: 'Maintenance',
          isIllustrative: true,
        },
      ],
      calculatedAt: '2026-12-10T10:00:00.000Z',
    } satisfies StationNavigationRouteResponse;

    const steps = buildBkcWayfindingSteps({
      entranceChoice: 'SOUTH',
      stepFreeOnly: true,
      platformNumber: 1,
      gateCode: 'G-BKC-1',
      coachCode: 'C1',
      seatNumber: '4C',
      navRoute: blockedRoute,
    });

    assert.ok(steps[0].title.includes('South'));
    assert.equal(steps[3].isRestricted, true);

    assert.equal(getStepVisualState(0, 2, false), 'completed');
    assert.equal(getStepVisualState(1, 2, false), 'completed');
    assert.equal(getStepVisualState(2, 2, false), 'current');
    assert.equal(getStepVisualState(5, 2, false), 'upcoming');
    assert.equal(getStepVisualState(3, 2, true), 'restricted');

    const segments = buildBkcRouteSegments({
      steps,
      activeStepIndex: 2,
      stepFreeOnly: true,
      entranceChoice: 'SOUTH',
    });

    assert.equal(segments.length, 7);
    assert.equal(segments[0].state, 'completed');
    assert.equal(segments[1].state, 'completed');
    assert.equal(segments[2].state, 'restricted');

    // Step-free routing connects Gate (idx 4) -> Platform (idx 5) through Lift Core
    const liftSeg = segments[4];
    assert.equal(liftSeg.usesAccessibleLift, true);
    assert.equal(liftSeg.points.length, 3);
    assert.deepEqual(liftSeg.points[1], {
      x: BKC_SCHEMATIC_INDOOR_LAYOUT.liftCore.x,
      y: BKC_SCHEMATIC_INDOOR_LAYOUT.liftCore.y,
    });
  });

  it('maps backend PassengerCheckpoint values cleanly to synchronized step indices', () => {
    assert.equal(stepIndexForBackendCheckpoint('AT_ENTRANCE'), 0);
    assert.equal(stepIndexForBackendCheckpoint('PASSED_SECURITY'), 1);
    assert.equal(stepIndexForBackendCheckpoint('TICKET_VERIFIED'), 2);
    assert.equal(stepIndexForBackendCheckpoint('AT_WAITING_AREA'), 3);
    assert.equal(stepIndexForBackendCheckpoint('AT_BOARDING_GATE'), 4);
    assert.equal(stepIndexForBackendCheckpoint('ON_PLATFORM'), 5);
    assert.equal(stepIndexForBackendCheckpoint('AT_COACH', 6), 6);
    assert.equal(stepIndexForBackendCheckpoint('AT_COACH', 7), 7);
    assert.equal(stepIndexForBackendCheckpoint('BOARDED'), 7);
  });
});
