import type {
  AccessibilityPrefs,
  BoardingStatus,
  CoachClass,
  JourneyState,
  LanguageCode,
  NotificationPrefs,
} from '@pravaha/contracts';

export type {
  AccessibilityPrefs,
  BoardingStatus,
  CoachClass,
  JourneyState,
  LanguageCode,
  NotificationPrefs,
};

export interface UserProfile {
  id: string;
  email: string | null;
  emailVerified?: boolean;
  phone: string | null;
  phoneVerified?: boolean;
  fullName: string;
  isGuest: boolean;
  authProvider?: 'email' | 'google' | 'phone' | 'guest';
  role: 'PASSENGER' | 'OPERATIONS_ADMIN';
  preferredLanguage: LanguageCode;
  notificationPrefs: NotificationPrefs;
  accessibilityPrefs: AccessibilityPrefs;
}

export interface StationFacility {
  id: string;
  name: string;
  zone: 'ENTRY' | 'SECURITY' | 'CONCOURSE' | 'PLATFORM';
  level: string;
  accessible: boolean;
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
  parkingInfo: {
    levels: string;
    evChargingBays: number;
    accessibleSpaces: number;
    pickupZone: string;
  };
  taxiInfo: {
    bayLocation: string;
    appCabPickup: string;
    metroLink: string;
  };
  facilities: StationFacility[];
  accessibilityNotes: string;
}

export interface TrainStop {
  stopSequence: number;
  code: string;
  name: string;
  shortName: string;
  arrivalTime?: string;
  departureTime?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  haltMinutes: number;
  platform: number;
  gate?: string;
  distanceKm?: number;
}

export interface TrainSearchResult {
  scheduleId: number;
  trainId: number;
  trainNumber: string;
  trainName: string;
  serviceType: 'LIMITED_STOP' | 'ALL_STOP' | 'EXPRESS_SHUTTLE';
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  maxSpeedKmh: number;
  travelDate: string;
  origin: {
    code: string;
    name: string;
    departureTime: string;
    platform: number;
    gate: string;
  };
  destination: {
    code: string;
    name: string;
    arrivalTime: string;
  };
  durationMinutes: number;
  distanceKm: number;
  intermediateStopsCount: number;
  stops: TrainStop[];
  classes: Record<
    CoachClass,
    { fareInr: number; availableSeats: number; totalSeats: number }
  >;
  totalAvailableSeats: number;
  meetsPassengerCount: boolean;
  isIllustrative: boolean;
  disclaimer: string;
}

export interface SeatItem {
  id: number;
  seatNumber: string;
  rowNum: number;
  colLetter: string;
  seatType: 'WINDOW' | 'AISLE' | 'MIDDLE';
  isAccessible: boolean;
  status: 'AVAILABLE' | 'OCCUPIED';
  lockedByMe: boolean;
}

export interface CoachLayout {
  id: number;
  coachCode: string;
  coachClass: CoachClass;
  seatCount: number;
  layoutType: '2+1' | '2+2' | '3+2';
  positionIndex: number;
  seats: SeatItem[];
}

export interface SimulationStateSnapshot {
  trainRunId?: number;
  runDate?: string;
  runMode?: 'LIVE' | 'SANDBOX';
  originCode?: string;
  destinationCode?: string;
  direction?: 'NORTHBOUND' | 'SOUTHBOUND';
  totalDistanceKm?: number;
  telemetrySource?: 'VIRTUAL_ENGINE' | 'EXTERNAL_FEED';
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
  phase: 'SCHEDULED' | 'BOARDING' | 'EN_ROUTE' | 'DWELLING' | 'APPROACHING' | 'ARRIVED' | 'CANCELLED';
  clockIsRunning?: boolean;
  clockVersion?: number;
  eventSeq?: number;
  stops?: Array<{
    stopSequence: number;
    stationCode: string;
    stationName: string;
    distanceKm: number;
  }>;
  updatedAt: string;
}

export interface BookingPassenger {
  id: string;
  fullName: string;
  age: number;
  gender: 'MALE' | 'FEMALE' | 'OTHER';
  idType: string;
  idLast4: string;
  seatId: number;
  coachCode: string;
  coachPosition: number;
  seatNumber: string;
  passengerFareInr: number;
  accessibilityNeed: boolean;
}

export interface BookingDetail {
  id: string;
  bookingRef: string;
  userId: string;
  scheduleId: number;
  trainRunId?: number | null;
  trainId: number;
  trainNumber: string;
  trainName: string;
  serviceType: string;
  direction: 'NORTHBOUND' | 'SOUTHBOUND';
  travelDate: string;
  origin: {
    code: string;
    name: string;
    city: string;
    departureTime: string;
  };
  destination: {
    code: string;
    name: string;
    city: string;
    arrivalTime: string;
  };
  durationMinutes: number;
  coachClass: CoachClass;
  journeyState: JourneyState;
  totalFareInr: number;
  fareBreakdown: {
    baseFareTotal: number;
    convenienceFee: number;
    gstInr: number;
    totalFareInr: number;
    isIllustrative?: boolean;
  };
  assignedPlatform: number;
  boardingGate: string;
  boardingStatus: BoardingStatus;
  paymentStatus: string;
  assistanceRequested: boolean;
  assistanceNote: string | null;
  createdAt: string;
  updatedAt: string;
  passengers: BookingPassenger[];
  ticket: {
    id: string;
    ticketCode: string;
    qrPayload: string;
    qrSignature: string;
    status: 'VALID' | 'USED' | 'CANCELLED';
    issuedAt: string;
  } | null;
  journeyHistory: Array<{
    fromState: JourneyState | null;
    toState: JourneyState;
    reason: string;
    triggeredBy: string;
    createdAt: string;
  }>;
  simulation: SimulationStateSnapshot | null;
}

export interface AppNotification {
  id: string;
  bookingId: string | null;
  trainId: number | null;
  trainRunId?: number | null;
  eventType: string;
  priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';
  title: string;
  body: string;
  templateKey?: string | null;
  metadata: Record<string, unknown>;
  action?: {
    type:
      | 'OPEN_TICKET_QR'
      | 'OPEN_LIVE_JOURNEY'
      | 'OPEN_STATION_NAV'
      | 'OPEN_RECOVERY_OFFER'
      | 'OPEN_PLATFORM_BOARDING'
      | 'NONE';
    labelKey: string;
    params: Record<string, unknown>;
  } | null;
  isRead: boolean;
  isStale?: boolean;
  expiresAt?: string | null;
  createdAt: string;
}

export interface RecentSearch {
  fromCode: string;
  toCode: string;
  date: string;
  passengers: number;
}
