import type {
  BoardingStatus,
  CoachClass,
  Direction,
  JourneyState,
  LanguageCode,
  NotificationEventType,
  NotificationPriority,
  OperationsEventType,
  PassengerCheckpoint,
  ReadinessCategory,
  RecommendationStatus,
  RecoveryDisruptionType,
  RecoveryOfferStatus,
  RecoveryOptionType,
  RunMode,
  ServiceType,
  SmartNotificationActionType,
  StationNavEdgeTransitionType,
  StationNavNodeType,
  StopBoardingWindow,
  StopStatus,
  TelemetrySource,
  TrainPhase,
  UserRole,
} from './enums.js';

export interface NotificationPrefs {
  departureReminder: boolean;
  boardingAlerts: boolean;
  platformChanges: boolean;
  delayAlerts: boolean;
  arrivalAlerts: boolean;
}

export interface AccessibilityPrefs {
  wheelchairAssistance: boolean;
  stepFreeRouteOnly: boolean;
  visualHighContrast: boolean;
  audioGuidance: boolean;
}

export interface ApiErrorEnvelope {
  error: string;
  code?: string;
  details?: unknown;
  retryAfterSeconds?: number;
  remainingAttempts?: number;
}

export interface StationFacility {
  id: string;
  name: string;
  zone: 'ENTRY' | 'SECURITY' | 'CONCOURSE' | 'PLATFORM';
  level: string;
  accessible: boolean;
}

export interface StationDto {
  id?: number;
  code: string;
  name: string;
  shortName: string;
  city: string;
  state: string;
  sequenceOrder: number;
  kmFromMumbai: number;
  isUnderground: boolean;
  latitude?: number;
  longitude?: number;
  platformCount: number;
  defaultBoardingGatePrefix: string;
  tagline?: string;
  parkingInfo?: {
    levels: string;
    evChargingBays: number;
    accessibleSpaces: number;
    pickupZone: string;
  };
  taxiInfo?: {
    bayLocation: string;
    appCabPickup: string;
    metroLink: string;
  };
  facilities?: StationFacility[];
  accessibilityNotes?: string;
}

export interface SimulationClockDto {
  environment: RunMode;
  activeRunDate: string;
  simMinutesSinceMidnight: number;
  speedMultiplier: number;
  isRunning: boolean;
  version: number;
  updatedAt: string;
}

export interface TrainRunStopSnapshot {
  id?: number;
  stopSequence: number;
  stationId: number;
  stationCode: string;
  stationName: string;
  scheduledArrivalMin: number;
  scheduledDepartureMin: number;
  estimatedArrivalMin: number;
  estimatedDepartureMin: number;
  actualArrivalMin?: number | null;
  actualDepartureMin?: number | null;
  assignedPlatform: number;
  assignedGate: string;
  boardingWindowStatus: StopBoardingWindow;
  stopStatus: StopStatus;
  distanceKm: number;
}

export interface RailwayRunSnapshot {
  trainRunId: number;
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  runDate: string;
  runMode: RunMode;
  originCode?: string;
  destinationCode?: string;
  direction?: Direction;
  totalDistanceKm?: number;
  isRunning: boolean;
  speedMultiplier: number;
  elapsedSimMinutes: number;
  progressRatio: number;
  currentKm: number;
  currentSpeedKmh: number;
  currentStationCode: string | null;
  nextStationCode: string | null;
  currentLatitude?: number;
  currentLongitude?: number;
  headingDeg?: number;
  etaNextStationMin: number;
  etaDestinationMin: number;
  delayMinutes: number;
  activePlatform: number;
  boardingStatus: BoardingStatus;
  phase: TrainPhase;
  clockIsRunning?: boolean;
  clockVersion?: number;
  eventSeq?: number;
  telemetrySource: TelemetrySource;
  isSimulated: boolean;
  stops?: TrainRunStopSnapshot[];
  updatedAt: string;
}

export interface SimulationStateSnapshot {
  trainRunId?: number;
  runDate?: string;
  runMode?: RunMode;
  originCode?: string;
  destinationCode?: string;
  direction?: Direction;
  totalDistanceKm?: number;
  telemetrySource?: TelemetrySource;
  isSimulated?: boolean;
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  isRunning: boolean;
  speedMultiplier: number;
  elapsedSimMinutes: number;
  progressRatio: number;
  currentKm: number;
  currentSpeedKmh: number;
  currentStationCode: string | null;
  nextStationCode: string | null;
  currentLatitude?: number;
  currentLongitude?: number;
  headingDeg?: number;
  etaNextStationMin: number;
  etaDestinationMin: number;
  delayMinutes: number;
  activePlatform: number;
  boardingStatus: BoardingStatus;
  phase: TrainPhase;
  clockIsRunning?: boolean;
  clockVersion?: number;
  eventSeq?: number;
  stops?: TrainRunStopSnapshot[];
  updatedAt: string;
}

export interface OpsAnalyticsResponse {
  bookingSummary: {
    totalRecords: number;
    nonCancelledCount: number;
    totalRevenueInr: number;
    byJourneyState: Record<string, number>;
  };
  eventSummary: {
    totalEvents: number;
    byEventType: Record<string, number>;
  };
  generatedAt: string;
}

export interface UserSummaryDto {
  id: string;
  email: string | null;
  emailVerified?: boolean;
  phone: string | null;
  phoneVerified?: boolean;
  fullName: string;
  isGuest?: boolean;
  authProvider?: 'email' | 'google' | 'phone' | 'guest';
  role: UserRole;
  preferredLanguage: LanguageCode;
  notificationPrefs?: NotificationPrefs;
  accessibilityPrefs?: AccessibilityPrefs;
  createdAt?: string | Date;
}

export interface TrainSummaryContract {
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  serviceType: ServiceType | string;
  direction: Direction;
  coachClass?: CoachClass;
  journeyState?: JourneyState;
  notificationEventType?: NotificationEventType;
  opsEventType?: OperationsEventType;
}

// 3A — Dynamic Station Navigation Contracts
export interface StationNavNodeDto {
  id: number;
  nodeCode: string;
  name: string;
  nodeType: StationNavNodeType;
  levelLabel: string;
  x: number;
  y: number;
  zLevel: number;
  platformNumber: number | null;
  gateCode: string | null;
  coachCode: string | null;
  isStepFree: boolean;
  isAccessibleFacility: boolean;
  isOperational: boolean;
  isIllustrative: boolean;
}

export interface StationNavEdgeDto {
  id: number;
  edgeCode: string;
  fromNodeId: number;
  toNodeId: number;
  fromNodeCode: string;
  toNodeCode: string;
  distanceMeters: number;
  traversalSeconds: number;
  direction: 'BIDIRECTIONAL' | 'FORWARD_ONLY';
  transitionType: StationNavEdgeTransitionType;
  isStepFree: boolean;
  isWheelchairAccessible: boolean;
  isTactileGuided: boolean;
  isOperational: boolean;
  isTemporarilyClosed: boolean;
  closureReason: string | null;
  isIllustrative: boolean;
}

export interface StationNavInstructionDto {
  stepIndex: number;
  fromNodeCode: string;
  toNodeCode: string;
  fromLabel: string;
  toLabel: string;
  levelLabel: string;
  transitionType: StationNavEdgeTransitionType;
  distanceMeters: number;
  traversalSeconds: number;
  isStepFree: boolean;
  isTactileGuided: boolean;
  instructionText: string;
  fromCoord: { x: number; y: number; z: number };
  toCoord: { x: number; y: number; z: number };
}

export interface StationNavigationRouteResponse {
  stationCode: string;
  stationName: string;
  isUnderground: boolean;
  isIllustrativeLayout: boolean;
  reachable: boolean;
  reroutedDueToClosure: boolean;
  closedEdgesEncountered: string[];
  resolvedPlatform: number;
  resolvedGate: string | null;
  resolvedCoach: string | null;
  stepFreeApplied: boolean;
  wheelchairApplied: boolean;
  fromNodeCode: string;
  toNodeCode: string;
  totalDistanceMeters: number;
  totalWalkSeconds: number;
  totalWalkMinutes: number;
  elevatorTransfers: number;
  unreachableReason?: string;
  instructions: StationNavInstructionDto[];
  geometry: Array<{ nodeCode: string; x: number; y: number; z: number; levelLabel: string }>;
  nodes: StationNavNodeDto[];
  edges: StationNavEdgeDto[];
  calculatedAt: string;
}

// 3B — Intelligent Journey Orchestration Contracts
export interface JourneyReadinessAssessment {
  category: ReadinessCategory;
  timeRemainingToBoardingCloseMin: number | null;
  estimatedWalkMin: number;
  securityBufferMin: number;
  accessibilityBufferMin: number;
  safetyBufferMin: number;
  netBufferMin: number | null;
  summary: string;
}

export interface JourneyRecommendationDto {
  id: string;
  bookingId: string;
  trainRunId: number | null;
  actionId: string;
  ruleCode: string;
  title: string;
  description: string;
  priority: NotificationPriority;
  priorityScore: number;
  readinessCategory: ReadinessCategory;
  readinessBufferMin: number | null;
  reason: string;
  recommendedDestination: {
    screen: string;
    stationCode?: string;
    platform?: number;
    gate?: string | null;
    coachCode?: string | null;
    targetNodeCode?: string;
  };
  relevantDeadline: string | null;
  availableActions: Array<{
    type: 'ACKNOWLEDGE' | 'NAVIGATE' | 'OPEN_TICKET' | 'VIEW_RECOVERY' | 'REQUEST_ASSISTANCE';
    label: string;
  }>;
  contextVersion: number;
  validityConditions: {
    validForJourneyStates: JourneyState[];
    validUntilSimMin?: number;
    platformNumber?: number;
    gateCode?: string | null;
  };
  status: RecommendationStatus;
  generatedAt: string;
  acknowledgedAt: string | null;
}

export interface JourneyOrchestrationSnapshot {
  bookingId: string;
  bookingRef: string;
  journeyState: JourneyState;
  currentCheckpoint: PassengerCheckpoint;
  checkpointUpdatedAt: string | null;
  stationCode: string;
  assignedPlatform: number;
  boardingGate: string;
  coachCode: string | null;
  readiness: JourneyReadinessAssessment;
  primaryRecommendation: JourneyRecommendationDto | null;
  activeRecommendations: JourneyRecommendationDto[];
  evaluatedAt: string;
  simTimeMinutes: number | null;
  isSimulated: boolean;
}

// 3C — Intelligent Journey Recovery Contracts
export interface JourneyRecoveryOfferDto {
  id: string;
  bookingId: string;
  disruptedTrainRunId: number;
  disruptionType: RecoveryDisruptionType;
  optionType: RecoveryOptionType;
  title: string;
  description: string;
  rankScore: number;
  candidateTrainRunId: number | null;
  candidateScheduleId: number | null;
  candidateTrainNumber: string | null;
  candidateDepartureIst: string | null;
  candidateArrivalIst: string | null;
  recommendedClass: CoachClass | null;
  availableSeatsCount: number | null;
  fareDeltaInr: number;
  requiresOperatorAssistance: boolean;
  isSelfServiceConfirmable: boolean;
  rankingFactors: {
    seatAvailabilityScore: number;
    departureProximityScore: number;
    arrivalImpactScore: number;
    accessibilityMatchScore: number;
  };
  routeSummary?: {
    totalWalkMinutes: number;
    stepFreeApplied: boolean;
    resolvedPlatform: number;
    resolvedGate: string | null;
  } | null;
  status: RecoveryOfferStatus;
  expiresAt: string;
  confirmedBookingId: string | null;
  createdAt: string;
}

// 3D — Actionable Smart Notification Contract
export interface SmartNotificationDto {
  id: string;
  bookingId: string | null;
  trainId: number | null;
  trainRunId: number | null;
  eventType: NotificationEventType | string;
  priority: NotificationPriority;
  title: string;
  body: string;
  templateKey: string | null;
  metadata: Record<string, string | number | boolean | null>;
  action: {
    type: SmartNotificationActionType;
    labelKey: string;
    params: Record<string, string | number | boolean | null>;
  } | null;
  isRead: boolean;
  isStale: boolean;
  expiresAt: string | null;
  createdAt: string;
}

// 3F — Secure Journey Sharing Contracts
export interface JourneyShareLinkDto {
  id: string;
  bookingId: string;
  label: string | null;
  expiresAt: string;
  revokedAt: string | null;
  lastAccessedAt: string | null;
  accessCount: number;
  createdAt: string;
  isActive: boolean;
}

export interface PublicSharedJourneyDto {
  trainNumber: string;
  trainName: string;
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  travelDate: string;
  runMode: RunMode;
  telemetrySource: TelemetrySource;
  isSimulated: boolean;
  journeyState: JourneyState;
  runPhase: TrainPhase;
  progressRatio: number;
  currentKm: number;
  currentSpeedKmh: number;
  currentStationCode: string | null;
  nextStationCode: string | null;
  etaNextStationMin: number;
  etaDestinationMin: number;
  delayMinutes: number;
  destinationPlatform: number | null;
  scheduledDepartureIst: string;
  scheduledArrivalIst: string;
  lastUpdatedAt: string;
  shareExpiresAt: string;
}
