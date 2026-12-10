export type UserRole = 'PASSENGER' | 'OPERATIONS_ADMIN';

export type LanguageCode = 'en' | 'hi' | 'gu' | 'mr';

export type JourneyState =
  | 'BOOKED'
  | 'AT_STATION'
  | 'BOARDING'
  | 'ONBOARD'
  | 'ARRIVING'
  | 'COMPLETED'
  | 'CANCELLED';

export type BoardingStatus = 'NOT_STARTED' | 'OPEN' | 'COMPLETED';

export type TrainPhase =
  | 'SCHEDULED'
  | 'BOARDING'
  | 'EN_ROUTE'
  | 'DWELLING'
  | 'APPROACHING'
  | 'ARRIVED'
  | 'CANCELLED';

export type RunMode = 'LIVE' | 'SANDBOX';

export type TelemetrySource = 'VIRTUAL_ENGINE' | 'EXTERNAL_FEED';

export type StopStatus = 'PENDING' | 'APPROACHING' | 'DWELLING' | 'DEPARTED' | 'SKIPPED';

export type StopBoardingWindow = 'NOT_OPEN' | 'OPEN' | 'CLOSING_SOON' | 'CLOSED';

export type OutboxStatus = 'PENDING' | 'DISPATCHED' | 'FAILED' | 'DEAD_LETTER';

export type CoachClass = 'BUSINESS' | 'EXECUTIVE' | 'STANDARD';

export type ServiceType = 'LIMITED_STOP' | 'ALL_STOP' | 'EXPRESS_SHUTTLE';

export type Direction = 'NORTHBOUND' | 'SOUTHBOUND';

export type Gender = 'MALE' | 'FEMALE' | 'OTHER';

export type PassengerIdType = 'AADHAAR' | 'PASSPORT' | 'PAN' | 'DRIVING_LICENSE';

export type TicketStatus = 'VALID' | 'USED' | 'CANCELLED';

export type NotificationEventType =
  | 'DEPARTURE_REMINDER'
  | 'BOARDING_STARTED'
  | 'PASSENGER_BOARDED'
  | 'PLATFORM_ASSIGNED'
  | 'PLATFORM_CHANGED'
  | 'TRAIN_DELAYED'
  | 'TRAIN_CANCELLED'
  | 'DESTINATION_APPROACHING'
  | 'JOURNEY_COMPLETED'
  | 'BOOKING_CONFIRMED'
  | 'BOOKING_CANCELLED'
  | 'PAYMENT_CONFIRMED'
  | 'PAYMENT_FAILED'
  | 'COACH_UPDATED'
  | 'JOURNEY_DISRUPTION'
  | 'BOARDING_CLOSING_SOON'
  | 'NAVIGATION_REROUTED'
  | 'RECOVERY_OFFERED';

export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export type StationNavNodeType =
  | 'ENTRANCE'
  | 'SECURITY'
  | 'TICKET_VERIFICATION'
  | 'BOARDING_GATE'
  | 'PLATFORM'
  | 'COACH_BOARDING'
  | 'ELEVATOR'
  | 'ESCALATOR'
  | 'STAIRS'
  | 'WAITING_AREA'
  | 'ACCESSIBLE_FACILITY';

export type StationNavEdgeTransitionType =
  | 'WALKWAY'
  | 'ELEVATOR'
  | 'ESCALATOR'
  | 'STAIRS'
  | 'RAMP'
  | 'SECURITY_LANE'
  | 'GATE_CHANNEL'
  | 'PLATFORM_WALK';

export type PassengerCheckpoint =
  | 'NONE'
  | 'AT_ENTRANCE'
  | 'PASSED_SECURITY'
  | 'TICKET_VERIFIED'
  | 'AT_WAITING_AREA'
  | 'AT_BOARDING_GATE'
  | 'ON_PLATFORM'
  | 'AT_COACH'
  | 'BOARDED';

export type ReadinessCategory =
  | 'ON_TRACK'
  | 'ATTENTION_REQUIRED'
  | 'AT_RISK'
  | 'CRITICAL';

export type RecommendationStatus =
  | 'ACTIVE'
  | 'ACKNOWLEDGED'
  | 'SUPERSEDED'
  | 'EXPIRED'
  | 'INVALIDATED';

export type RecoveryDisruptionType =
  | 'TRAIN_DELAY'
  | 'TRAIN_CANCELLED'
  | 'PLATFORM_CHANGE'
  | 'GATE_CLOSURE'
  | 'MISSED_BOARDING_WINDOW'
  | 'PATH_UNAVAILABLE'
  | 'INSUFFICIENT_TIME';

export type RecoveryOptionType =
  | 'UPDATED_ROUTE'
  | 'ALTERNATIVE_BOARDING'
  | 'REVISED_ETA'
  | 'ALTERNATIVE_TRAIN'
  | 'ASSISTANCE_REQUEST'
  | 'REBOOKING_SUGGESTION';

export type RecoveryOfferStatus =
  | 'OFFERED'
  | 'ACCEPTED'
  | 'ASSISTANCE_REQUESTED'
  | 'DISMISSED'
  | 'EXPIRED'
  | 'SUPERSEDED';

export type SmartNotificationActionType =
  | 'OPEN_TICKET_QR'
  | 'OPEN_LIVE_JOURNEY'
  | 'OPEN_STATION_NAV'
  | 'OPEN_RECOVERY_OFFER'
  | 'OPEN_PLATFORM_BOARDING'
  | 'NONE';

export type RealtimeEventType =
  | 'TRAIN_POSITION_UPDATED'
  | 'TRAIN_DELAYED'
  | 'PLATFORM_CHANGED'
  | 'BOARDING_STARTED'
  | 'PASSENGER_BOARDED'
  | 'DESTINATION_APPROACHING'
  | 'JOURNEY_COMPLETED';

export type OperationsEventType = RealtimeEventType | 'OPERATIONAL_ANNOUNCEMENT';

export type AnnouncementPriority = 'NORMAL' | 'HIGH' | 'CRITICAL';

export type ApiErrorCode =
  | 'INVALID_PARAMETER'
  | 'INVALID_PHONE_NUMBER'
  | 'FORBIDDEN'
  | 'UNAUTHORIZED'
  | 'TAMPERED_TICKET'
  | 'INVALID_TICKET'
  | 'CANCELLED_BOOKING'
  | 'WRONG_TRAIN'
  | 'ALREADY_BOARDED'
  | 'NOT_ELIGIBLE_FOR_BOARDING'
  | 'VALIDATION_ERROR'
  | 'INTERNAL_ERROR';
