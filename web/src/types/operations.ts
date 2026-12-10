import type {
  BoardingStatus,
  JourneyState,
  RunMode,
  SimulationClockDto,
  TrainPhase,
} from '@pravaha/contracts';

export type { BoardingStatus, JourneyState, RunMode, SimulationClockDto };
export type SimPhase = TrainPhase;

export interface OperatorUser {
  id: string;
  email: string | null;
  phone: string | null;
  fullName: string;
  isGuest: boolean;
  role: 'PASSENGER' | 'OPERATIONS_ADMIN';
  preferredLanguage: string;
}

export interface Station {
  id: number;
  code: string;
  name: string;
  shortName: string;
  city: string;
  state: string;
  sequenceOrder: number;
  kmFromMumbai: number;
  isUnderground: boolean;
  latitude: number;
  longitude: number;
  platformCount: number;
  defaultBoardingGatePrefix: string;
  tagline: string;
}

export interface SimulationSnapshot {
  trainRunId?: number;
  runDate?: string;
  runMode?: 'LIVE' | 'SANDBOX';
  originCode?: string;
  destinationCode?: string;
  direction?: 'NORTHBOUND' | 'SOUTHBOUND';
  totalDistanceKm?: number;
  telemetrySource?: 'VIRTUAL_ENGINE' | 'EXTERNAL_FEED';
  isSimulated?: boolean;
  scheduleId?: number;
  trainId?: number;
  trainNumber?: string;
  trainName?: string;
  isRunning: boolean;
  speedMultiplier: number;
  elapsedSimMinutes?: number;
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
  phase: SimPhase;
  clockIsRunning?: boolean;
  clockVersion?: number;
  eventSeq?: number;
  stops?: Array<{
    stopSequence: number;
    stationCode: string;
    stationName: string;
    distanceKm: number;
    assignedPlatform?: number;
    assignedGate?: string;
    stopStatus?: string;
    boardingWindowStatus?: string;
  }>;
  updatedAt: string;
}

export interface OpsTrainSummary {
  trainRunId?: number;
  runDate?: string;
  runMode?: 'LIVE' | 'SANDBOX';
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  serviceType: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  totalCoaches?: number;
  maxSpeedKmh?: number;
  departureTime: string;
  arrivalTime: string;
  durationMinutes: number;
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  assignedPlatform?: number;
  boardingGate?: string;
  stopsCount?: number;
  bookingCount?: number;
  simulation: SimulationSnapshot;
}

export interface OpsOverviewResponse {
  kpis: {
    totalScheduledTrains: number;
    activeTrains: number;
    onTimeTrains: number;
    delayedTrains: number;
    boardingTrains: number;
    completedJourneys: number;
    passengerBookings: number;
    activePassengerBookings: number;
    onboardPassengers: number;
    completedBookings: number;
    occupiedPlatforms: number;
    totalPlatforms: number;
    platformOccupancyPct: number;
  };
  trains: OpsTrainSummary[];
  alerts: Array<{
    id: string;
    scheduleId: number;
    trainNumber: string;
    severity: 'WARNING' | 'INFO';
    title: string;
    detail: string;
  }>;
  recentEvents: OpsEventRecord[];
  serverTimestamp: string;
}

export interface OpsEventRecord {
  id: number;
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  eventType: string;
  payload: Record<string, unknown>;
  triggeredBy: string;
  createdAt: string;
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

export interface OpsTrainDetail {
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  serviceType: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  routeName: string;
  originCode: string;
  destinationCode: string;
  totalDistanceKm: number;
  maxSpeedKmh: number;
  totalCoaches: number;
  departureTime: string;
  arrivalTime: string;
  durationMinutes: number;
  stops: Array<{
    stopSequence: number;
    stationId: number;
    code: string;
    name: string;
    shortName: string;
    scheduledArrival: string;
    scheduledDeparture: string;
    platform: number;
    gate: string;
    haltMinutes: number;
    distanceKm: number;
  }>;
  coaches: Array<{
    id: number;
    coachCode: string;
    coachClass: string;
    seatCount: number;
    occupiedCount: number;
    layoutType: string;
    positionIndex: number;
  }>;
  bookingSummary: Record<string, number>;
  recentEvents: Array<{
    id: number;
    event_type: string;
    payload: Record<string, unknown>;
    triggered_by: string;
    created_at: string;
  }>;
  simulation: SimulationSnapshot;
}

export interface PlatformTrainItem {
  trainRunId?: number;
  scheduleId: number;
  trainNumber: string;
  trainName: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  serviceType: string;
  platformNumber: number;
  gate: string;
  arrivalTime: string;
  departureTime: string;
  boardingStatus: BoardingStatus;
  phase: SimPhase;
  delayMinutes: number;
  bookingCount: number;
}

export interface PlatformCardData {
  id: number;
  platformNumber: number;
  boardingGate: string;
  status: string;
  assignedTrains: PlatformTrainItem[];
  activeTrain: PlatformTrainItem | null;
  occupancyPct: number;
}

export interface OpsBookingRecord {
  id: string;
  bookingRef: string;
  scheduleId: number;
  trainNumber: string;
  trainName: string;
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  travelDate: string;
  coachClass: string;
  journeyState: JourneyState;
  boardingStatus: BoardingStatus;
  assignedPlatform: number;
  boardingGate: string;
  totalFareInr: number;
  paymentStatus: string;
  assistanceRequested: boolean;
  ticketCode: string | null;
  ticketStatus: string | null;
  passengers: Array<{
    id: string;
    fullName: string;
    age: number;
    gender: string;
    idLast4: string;
    coachCode: string;
    seatNumber: string;
    accessibilityNeed: boolean;
  }>;
  createdAt: string;
}

export interface OpsAnnouncement {
  id: string;
  title: string;
  message: string;
  announcementType: string;
  scheduleId: number | null;
  trainNumber?: string | null;
  trainName?: string | null;
  stationCode: string | null;
  targetAudience: string;
  priority: 'NORMAL' | 'HIGH' | 'CRITICAL';
  deliveredCount: number;
  createdAt: string;
}

export interface GateScanResponse {
  valid: boolean;
  code: string;
  message: string;
  bookingRef?: string;
  trainNumber?: string;
  journeyState?: JourneyState;
  ticket?: {
    ticketCode: string;
    bookingId: string;
    bookingRef: string;
    trainNumber: string;
    trainName: string;
    originCode: string;
    destinationCode: string;
    assignedPlatform: number;
    boardingGate: string;
    journeyState: JourneyState;
    passengers: Array<{
      full_name: string;
      coach_code: string;
      seat_number: string;
    }>;
  };
}
