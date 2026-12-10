import { COACH_ORDER } from '@pravaha/contracts';
import type {
  PassengerCheckpoint,
  StationNavEdgeDto,
  StationNavigationRouteResponse,
} from '@pravaha/contracts';

export const BKC_MASTER_PLAN_WIDTH = 1122;
export const BKC_MASTER_PLAN_HEIGHT = 1402;
export const BKC_MASTER_PLAN_ASPECT_RATIO = BKC_MASTER_PLAN_WIDTH / BKC_MASTER_PLAN_HEIGHT;

export type BkcEntranceChoice = 'NORTH' | 'SOUTH';

export type WayfindingStepId =
  | 'ENTRANCE'
  | 'SECURITY'
  | 'QR_CHECK'
  | 'LOUNGE'
  | 'GATE'
  | 'PLATFORM'
  | 'COACH'
  | 'SEAT';

export type WayfindingVisualState = 'completed' | 'current' | 'upcoming' | 'restricted';

export interface BkcLandmark {
  id: string;
  label: string;
  shortLabel: string;
  category: 'ENTRANCE' | 'MOBILITY' | 'ROAD' | 'PARK' | 'BUILDING' | 'ACCESS';
  x: number;
  y: number;
  isSchematicIndoor?: boolean;
}

/**
 * Verified exterior landmark positions anchored directly to
 * mobile/assets/images/pravaha-bkc-terminal-master-plan.png (1122 x 1402).
 */
export const BKC_EXTERIOR_LANDMARKS: BkcLandmark[] = [
  {
    id: 'BKC_ROAD_NORTH',
    label: 'BKC Road North',
    shortLabel: 'BKC Rd (N)',
    category: 'ROAD',
    x: 561,
    y: 140,
  },
  {
    id: 'TAXI_BAY',
    label: 'Taxi Bay',
    shortLabel: 'Taxi Bay',
    category: 'MOBILITY',
    x: 326,
    y: 252,
  },
  {
    id: 'DROP_OFF_LANE',
    label: 'Drop-off Lane',
    shortLabel: 'Drop-off',
    category: 'MOBILITY',
    x: 561,
    y: 248,
  },
  {
    id: 'BUS_BAY',
    label: 'Bus Bay',
    shortLabel: 'Bus Bay',
    category: 'MOBILITY',
    x: 780,
    y: 252,
  },
  {
    id: 'NORTH_ENTRANCE',
    label: 'North Station Entrance',
    shortLabel: 'Entrance (N)',
    category: 'ENTRANCE',
    x: 561,
    y: 318,
  },
  {
    id: 'STATION_BUILDING',
    label: 'Station Building',
    shortLabel: 'Terminal B1/B2',
    category: 'BUILDING',
    x: 561,
    y: 525,
  },
  {
    id: 'SOUTH_ENTRANCE',
    label: 'South Station Entrance',
    shortLabel: 'Entrance (S)',
    category: 'ENTRANCE',
    x: 561,
    y: 798,
  },
  {
    id: 'PEDESTRIAN_SKYWALK',
    label: 'Pedestrian Skywalk',
    shortLabel: 'Skywalk',
    category: 'ACCESS',
    x: 778,
    y: 942,
  },
  {
    id: 'BKC_CENTRAL_PARK',
    label: 'BKC Central Park',
    shortLabel: 'Central Park',
    category: 'PARK',
    x: 561,
    y: 1005,
  },
  {
    id: 'BKC_ROAD_SOUTH',
    label: 'BKC Road South',
    shortLabel: 'BKC Rd (S)',
    category: 'ROAD',
    x: 561,
    y: 1140,
  },
];

/**
 * Configurable schematic indoor overlay coordinates (Concourse Level B1 & Island
 * Platforms Level B2). Explicitly marked as schematic because the architectural
 * BKC master plan shows exterior site topography rather than interior floor plans.
 */
export interface BkcIndoorSchematicLayout {
  isSchematicIndoorProjection: true;
  liftCore: { x: number; y: number; label: string };
  accessibleRampNorth: { x: number; y: number; label: string };
  concourseSecurity: { standard: { x: number; y: number }; priority: { x: number; y: number } };
  qrVerification: { x: number; y: number };
  waitingLounge: { x: number; y: number };
  boardingGateX: number;
  boardingGateY: number;
  platformYByNumber: Record<number, number>;
  coachXByCode: Record<string, number>;
}

export const BKC_SCHEMATIC_INDOOR_LAYOUT: BkcIndoorSchematicLayout = {
  isSchematicIndoorProjection: true,
  liftCore: { x: 355, y: 536, label: 'Step-Free Lifts (B1→B2)' },
  accessibleRampNorth: { x: 262, y: 344, label: 'Step-Free Access Ramp' },
  concourseSecurity: {
    standard: { x: 465, y: 396 },
    priority: { x: 385, y: 396 },
  },
  qrVerification: { x: 560, y: 446 },
  waitingLounge: { x: 775, y: 496 },
  boardingGateX: 545,
  boardingGateY: 548,
  platformYByNumber: {
    1: 618,
    2: 646,
    3: 674,
  },
  coachXByCode: {
    B1: 495,
    E1: 545,
    E2: 595,
    C1: 645,
    C2: 695,
    C3: 745,
  },
};

export interface BkcWayfindingStep {
  id: WayfindingStepId;
  stepNumber: number;
  shortLabel: string;
  title: string;
  levelLabel: string;
  instruction: string;
  nextDestination: string;
  backendCheckpoint: Exclude<PassengerCheckpoint, 'NONE'>;
  x: number;
  y: number;
  isSchematicIndoor: boolean;
  isRestricted: boolean;
}

export interface BkcRouteSegment {
  fromStepIndex: number;
  toStepIndex: number;
  points: Array<{ x: number; y: number }>;
  state: WayfindingVisualState;
  usesAccessibleLift: boolean;
}

export function resolveCoachX(coachCode?: string | null): number {
  if (!coachCode) return 595;
  const upper = coachCode.toUpperCase();
  if (BKC_SCHEMATIC_INDOOR_LAYOUT.coachXByCode[upper] != null) {
    return BKC_SCHEMATIC_INDOOR_LAYOUT.coachXByCode[upper];
  }
  const idx = COACH_ORDER.indexOf(upper as (typeof COACH_ORDER)[number]);
  if (idx >= 0) {
    return 495 + idx * 50;
  }
  return 595;
}

export function resolvePlatformY(platformNumber: number): number {
  return (
    BKC_SCHEMATIC_INDOOR_LAYOUT.platformYByNumber[platformNumber] ??
    BKC_SCHEMATIC_INDOOR_LAYOUT.platformYByNumber[1]
  );
}

export function stepIndexForBackendCheckpoint(
  checkpoint: PassengerCheckpoint | undefined,
  currentStepIndex?: number
): number {
  switch (checkpoint) {
    case 'PASSED_SECURITY':
      return 1;
    case 'TICKET_VERIFIED':
      return 2;
    case 'AT_WAITING_AREA':
      return 3;
    case 'AT_BOARDING_GATE':
      return 4;
    case 'ON_PLATFORM':
      return 5;
    case 'AT_COACH':
      return currentStepIndex === 7 ? 7 : 6;
    case 'BOARDED':
      return 7;
    case 'AT_ENTRANCE':
    case 'NONE':
    default:
      return 0;
  }
}

export function getClosedEdgeNodes(navRoute?: StationNavigationRouteResponse | null): StationNavEdgeDto[] {
  if (!navRoute?.edges) return [];
  return navRoute.edges.filter((e) => e.isTemporarilyClosed || !e.isOperational);
}

function hasClosureMatchingKeyword(
  closedEdges: StationNavEdgeDto[],
  blockedNames: string[],
  keywords: string[]
): boolean {
  const haystack = [
    ...closedEdges.map((e) => `${e.edgeCode} ${e.fromNodeCode} ${e.toNodeCode} ${e.closureReason ?? ''}`),
    ...blockedNames,
  ]
    .join(' ')
    .toUpperCase();
  return keywords.some((kw) => haystack.includes(kw));
}

export function buildBkcWayfindingSteps(params: {
  entranceChoice: BkcEntranceChoice;
  stepFreeOnly: boolean;
  platformNumber: number;
  gateCode: string;
  coachCode?: string | null;
  seatNumber?: string | null;
  navRoute?: StationNavigationRouteResponse | null;
}): BkcWayfindingStep[] {
  const {
    entranceChoice,
    stepFreeOnly,
    platformNumber,
    gateCode,
    coachCode,
    seatNumber,
    navRoute,
  } = params;

  const layout = BKC_SCHEMATIC_INDOOR_LAYOUT;
  const platY = resolvePlatformY(platformNumber);
  const coachX = resolveCoachX(coachCode);
  const closedEdges = getClosedEdgeNodes(navRoute);
  const blockedNames = navRoute?.closedEdgesEncountered ?? [];

  const securityRestricted =
    !stepFreeOnly &&
    hasClosureMatchingKeyword(closedEdges, blockedNames, ['SECURITY_MAIN']);
  const loungeRestricted = hasClosureMatchingKeyword(closedEdges, blockedNames, ['WAITING_LOUNGE']);
  const gateRestricted = hasClosureMatchingKeyword(closedEdges, blockedNames, [`GATE_${platformNumber}`]);

  const entranceCoord =
    entranceChoice === 'SOUTH'
      ? { x: 561, y: 798 }
      : stepFreeOnly
        ? { x: 525, y: 328 }
        : { x: 561, y: 318 };

  const securityCoord = stepFreeOnly
    ? layout.concourseSecurity.priority
    : layout.concourseSecurity.standard;

  const seatX = Math.min(845, coachX + 95);
  const platformLabel = `Platform ${platformNumber}`;
  const gateLabel = gateCode || `G-BKC-${platformNumber}`;

  const steps: BkcWayfindingStep[] = [
    {
      id: 'ENTRANCE',
      stepNumber: 1,
      shortLabel: 'Entrance',
      title:
        entranceChoice === 'NORTH'
          ? 'North Station Entrance — Drop-off Forecourt'
          : 'South Station Entrance — Plaza & Skywalk',
      levelLabel: 'Ground Level',
      instruction:
        entranceChoice === 'NORTH'
          ? stepFreeOnly
            ? 'Enter via Station Entrance (N) from the Drop-off Lane, Taxi Bay, or Bus Bay using step-free level paving.'
            : 'Proceed to Station Entrance (N) directly ahead of the Drop-off Lane between Taxi Bay and Bus Bay.'
          : 'Enter via Station Entrance (S) from the BKC Central Park Plaza or Pedestrian Skywalk above BKC Road (South).',
      nextDestination: stepFreeOnly ? 'Priority Security Lane (B1)' : 'Security Checkpoint (B1)',
      backendCheckpoint: 'AT_ENTRANCE',
      x: entranceCoord.x,
      y: entranceCoord.y,
      isSchematicIndoor: false,
      isRestricted: false,
    },
    {
      id: 'SECURITY',
      stepNumber: 2,
      shortLabel: 'Security Check',
      title: stepFreeOnly ? 'Priority Accessible Security Lane' : 'Baggage & Security Checkpoint',
      levelLabel: 'Concourse B1 (Schematic)',
      instruction: stepFreeOnly
        ? 'Follow the accessible step-free route to the wide-aisle Priority Security Lane on Concourse B1.'
        : `Proceed inside the ${entranceChoice === 'NORTH' ? 'North' : 'South'} Atrium down to Concourse B1 for baggage X-ray and security screening.`,
      nextDestination: 'QR Ticket Verification Gates (B1)',
      backendCheckpoint: 'PASSED_SECURITY',
      x: securityCoord.x,
      y: securityCoord.y,
      isSchematicIndoor: true,
      isRestricted: securityRestricted,
    },
    {
      id: 'QR_CHECK',
      stepNumber: 3,
      shortLabel: 'QR Check',
      title: 'QR / Ticket Verification Gates',
      levelLabel: 'Concourse B1 (Schematic)',
      instruction:
        'Present your PRAVAHA digital QR ticket at the Concourse B1 smart fare verification gates.',
      nextDestination: 'Concourse Waiting Lounge (B1)',
      backendCheckpoint: 'TICKET_VERIFIED',
      x: layout.qrVerification.x,
      y: layout.qrVerification.y,
      isSchematicIndoor: true,
      isRestricted: false,
    },
    {
      id: 'LOUNGE',
      stepNumber: 4,
      shortLabel: 'Lounge',
      title: 'Concourse Waiting Lounge',
      levelLabel: 'Concourse B1 (Schematic)',
      instruction: `Wait in the Concourse B1 Passenger Lounge and monitor overhead displays for ${platformLabel} (${gateLabel}).`,
      nextDestination: `Assigned Gate ${gateLabel}`,
      backendCheckpoint: 'AT_WAITING_AREA',
      x: layout.waitingLounge.x,
      y: layout.waitingLounge.y,
      isSchematicIndoor: true,
      isRestricted: loungeRestricted,
    },
    {
      id: 'GATE',
      stepNumber: 5,
      shortLabel: 'Gate',
      title: `Boarding Gate ${gateLabel}`,
      levelLabel: 'Concourse B1 → B2 (Schematic)',
      instruction: stepFreeOnly
        ? `Continue to Gate ${gateLabel} and take Lift Core B1→B2 directly down to ${platformLabel}.`
        : `Proceed toward assigned Gate ${gateLabel} and descend via escalators or lifts to Platform Level B2.`,
      nextDestination: `${platformLabel} (Level B2)`,
      backendCheckpoint: 'AT_BOARDING_GATE',
      x: layout.boardingGateX,
      y: layout.boardingGateY,
      isSchematicIndoor: true,
      isRestricted: gateRestricted,
    },
    {
      id: 'PLATFORM',
      stepNumber: 6,
      shortLabel: 'Platform',
      title: `${platformLabel} (Island Platform B2)`,
      levelLabel: 'Platform B2 (Schematic)',
      instruction: coachCode
        ? `Arrive at ${platformLabel} on Level B2 and look for the overhead digital Coach ${coachCode} display.`
        : `Arrive at ${platformLabel} on Level B2 and follow platform screen door markers.`,
      nextDestination: coachCode ? `Coach ${coachCode} Zone` : 'Coach Boarding Zone',
      backendCheckpoint: 'ON_PLATFORM',
      x: 395,
      y: platY,
      isSchematicIndoor: true,
      isRestricted: false,
    },
    {
      id: 'COACH',
      stepNumber: 7,
      shortLabel: 'Coach',
      title: coachCode ? `Coach ${coachCode} Boarding Zone` : 'Assigned Coach Zone',
      levelLabel: `PF ${platformNumber} • Coach Marker`,
      instruction: coachCode
        ? `Walk along ${platformLabel} to Platform Screen Door zone for Coach ${coachCode}.`
        : `Align with your reserved coach indicator along ${platformLabel}.`,
      nextDestination:
        seatNumber && coachCode ? `Seat ${seatNumber} (Coach ${coachCode})` : 'Reserved Seat',
      backendCheckpoint: 'AT_COACH',
      x: coachX,
      y: platY,
      isSchematicIndoor: true,
      isRestricted: false,
    },
    {
      id: 'SEAT',
      stepNumber: 8,
      shortLabel: 'Seat / Board',
      title:
        seatNumber && coachCode
          ? `Board & Seat ${seatNumber} (${coachCode})`
          : 'Board Train & Take Seat',
      levelLabel: 'Train Interior',
      instruction:
        seatNumber && coachCode
          ? `Board Coach ${coachCode} when doors open and proceed to Seat ${seatNumber}.`
          : 'Board the train when platform doors open and take your reserved seat.',
      nextDestination: 'Ready for Departure',
      backendCheckpoint: 'AT_COACH',
      x: seatX,
      y: platY,
      isSchematicIndoor: true,
      isRestricted: false,
    },
  ];

  // When backend route returned specific live instructions matching this checkpoint, prepend useful step metric context without altering BKC landmark coordinates.
  if (navRoute && !navRoute.reachable && navRoute.unreachableReason) {
    const blockedIdx = stepIndexForBackendCheckpoint(undefined);
    if (steps[blockedIdx]) {
      steps[blockedIdx].instruction = `${navRoute.unreachableReason} (${steps[blockedIdx].instruction})`;
    }
  }

  return steps;
}

export function getStepVisualState(
  stepIndex: number,
  activeStepIndex: number,
  isRestricted: boolean
): WayfindingVisualState {
  if (isRestricted) return 'restricted';
  if (stepIndex < activeStepIndex) return 'completed';
  if (stepIndex === activeStepIndex) return 'current';
  return 'upcoming';
}

export function buildBkcRouteSegments(params: {
  steps: BkcWayfindingStep[];
  activeStepIndex: number;
  stepFreeOnly: boolean;
  entranceChoice: BkcEntranceChoice;
}): BkcRouteSegment[] {
  const { steps, activeStepIndex, stepFreeOnly, entranceChoice } = params;
  const segments: BkcRouteSegment[] = [];
  const lift = BKC_SCHEMATIC_INDOOR_LAYOUT.liftCore;

  for (let i = 0; i < steps.length - 1; i++) {
    const from = steps[i];
    const to = steps[i + 1];
    const points: Array<{ x: number; y: number }> = [{ x: from.x, y: from.y }];

    const usesAccessibleLift =
      stepFreeOnly && from.id === 'GATE' && to.id === 'PLATFORM';
    if (usesAccessibleLift) {
      points.push({ x: lift.x, y: lift.y });
    } else if (entranceChoice === 'SOUTH' && from.id === 'ENTRANCE' && to.id === 'SECURITY') {
      // Guide cleanly around the central concourse spine from South Entrance up to B1 Security
      points.push({ x: 430, y: 695 }, { x: 405, y: 525 });
    }

    points.push({ x: to.x, y: to.y });

    const state: WayfindingVisualState =
      from.isRestricted || to.isRestricted
        ? 'restricted'
        : i < activeStepIndex
          ? 'completed'
          : i === activeStepIndex
            ? 'current'
            : 'upcoming';

    segments.push({
      fromStepIndex: i,
      toStepIndex: i + 1,
      points,
      state,
      usesAccessibleLift,
    });
  }

  return segments;
}
