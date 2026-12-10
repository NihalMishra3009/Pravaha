import { z } from 'zod';
import { SIMULATOR_BOUNDS } from './corridor.js';

// Auth & Preferences Schemas
export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(6).max(20).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const guestSchema = z.object({
  fullName: z.string().min(2).max(80).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

export const preferencesSchema = z.object({
  fullName: z.string().min(2).max(120).optional(),
  phone: z.string().max(30).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
  notificationPrefs: z
    .object({
      departureReminder: z.boolean(),
      boardingAlerts: z.boolean(),
      platformChanges: z.boolean(),
      delayAlerts: z.boolean(),
      arrivalAlerts: z.boolean(),
    })
    .partial()
    .optional(),
  accessibilityPrefs: z
    .object({
      wheelchairAssistance: z.boolean(),
      stepFreeRouteOnly: z.boolean(),
      visualHighContrast: z.boolean(),
      audioGuidance: z.boolean(),
    })
    .partial()
    .optional(),
  clientUpdatedAt: z.string().datetime().optional(),
});

export const otpRequestSchema = z.object({
  phone: z.string().min(8).max(24),
});

export const otpVerifySchema = z.object({
  phone: z.string().min(8).max(24),
  otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
  fullName: z.string().min(2).max(120).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

export const firebasePhoneSchema = z.object({
  idToken: z.string().min(20),
  fullName: z.string().min(2).max(120).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

export const emailOtpRequestSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(255),
});

export const emailOtpVerifySchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(255),
  otp: z.string().regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
  fullName: z.string().trim().min(2).max(120).optional(),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

export const googleAuthSchema = z.object({
  idToken: z.string().min(20),
  preferredLanguage: z.enum(['en', 'hi', 'gu', 'mr']).optional(),
});

// Corridor Search Schemas
export const searchQuerySchema = z.object({
  from: z.string().min(2).max(10),
  to: z.string().min(2).max(10),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  passengers: z.coerce.number().int().min(1).max(6).default(1),
  serviceType: z.enum(['ALL', 'LIMITED_STOP', 'ALL_STOP', 'EXPRESS_SHUTTLE']).optional(),
});

// Reservation & Ticketing Schemas
export const lockSeatsSchema = z.object({
  scheduleId: z.number().int().positive(),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  seatIds: z.array(z.number().int().positive()).min(1).max(6),
  originCode: z.string().min(2).max(10).optional(),
  destinationCode: z.string().min(2).max(10).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
});

export const createBookingSchema = z.object({
  scheduleId: z.number().int().positive(),
  originCode: z.string().min(2).max(10),
  destinationCode: z.string().min(2).max(10),
  travelDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  coachClass: z.enum(['BUSINESS', 'EXECUTIVE', 'STANDARD']),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  passengers: z
    .array(
      z.object({
        fullName: z.string().min(2).max(120),
        age: z.number().int().min(1).max(120),
        gender: z.enum(['MALE', 'FEMALE', 'OTHER']),
        idType: z.enum(['AADHAAR', 'PASSPORT', 'PAN', 'DRIVING_LICENSE']).default('AADHAAR'),
        idLast4: z.string().regex(/^\d{4}$/).default('0000'),
        seatId: z.number().int().positive(),
        accessibilityNeed: z.boolean().default(false),
      })
    )
    .min(1)
    .max(6),
});

export const assistanceSchema = z.object({
  note: z.string().trim().min(1).max(240).optional(),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

export const validateTicketSchema = z.object({
  qrPayload: z.string().min(10),
});

// Operations & Simulator Schemas
export const platformAssignSchema = z.object({
  scheduleId: z.number().int().positive(),
  stationCode: z.string().min(2).max(10),
  newPlatform: z.number().int().min(1).max(6),
  newGate: z.string().max(24).optional(),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  trainRunId: z.number().int().positive().optional(),
});

export const gateScanSchema = z
  .object({
    qrPayload: z.string().optional(),
    bookingRef: z.string().optional(),
    expectedScheduleId: z.number().int().positive().optional(),
    gateId: z.string().max(30).optional(),
    gateStationCode: z.string().min(2).max(10).optional(),
    autoOpenBoarding: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.qrPayload?.trim() || v.bookingRef?.trim()), {
    message: 'Provide either a QR ticket payload or a booking reference',
  });

export const announcementSchema = z
  .object({
    title: z.string().min(3).max(160),
    message: z.string().min(5).max(800),
    announcementType: z.enum([
      'PLATFORM_CHANGED',
      'TRAIN_DELAYED',
      'BOARDING_STARTED',
      'BOARDING_GATE',
      'TRAIN_CANCELLED',
      'DESTINATION_APPROACHING',
      'GENERAL',
    ]),
    scheduleId: z.number().int().positive().nullable().optional(),
    stationCode: z.string().max(10).nullable().optional(),
    targetAudience: z.enum([
      'TRAIN_PASSENGERS',
      'STATION_PASSENGERS',
      'PLATFORM_AFFECTED',
      'DELAY_AFFECTED',
    ]),
    priority: z.enum(['NORMAL', 'HIGH', 'CRITICAL']).default('NORMAL'),
  })
  .refine(
    (v) => {
      if (v.targetAudience === 'TRAIN_PASSENGERS') return Boolean(v.scheduleId);
      if (v.targetAudience === 'STATION_PASSENGERS') return Boolean(v.stationCode);
      if (v.targetAudience === 'PLATFORM_AFFECTED') return Boolean(v.scheduleId || v.stationCode);
      return true;
    },
    { message: 'Targeted announcement requires matching train or station selection' }
  );

export const simulatorStartSchema = z
  .object({
    speedMultiplier: z
      .number()
      .int()
      .min(SIMULATOR_BOUNDS.minSpeedMultiplier)
      .max(SIMULATOR_BOUNDS.maxSpeedMultiplier)
      .optional(),
    runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
    trainRunId: z.number().int().positive().optional(),
  })
  .optional()
  .default({});

export const simulatorRunScopeSchema = z
  .object({
    runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
    trainRunId: z.number().int().positive().optional(),
  })
  .optional()
  .default({});

export const simulatorSpeedSchema = z.object({
  speedMultiplier: z
    .number()
    .int()
    .min(SIMULATOR_BOUNDS.minSpeedMultiplier)
    .max(SIMULATOR_BOUNDS.maxSpeedMultiplier),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  trainRunId: z.number().int().positive().optional(),
});

export const simulatorDelaySchema = z.object({
  delayMinutes: z
    .number()
    .int()
    .min(SIMULATOR_BOUNDS.minDelayMinutes)
    .max(SIMULATOR_BOUNDS.maxDelayMinutes),
  reason: z.string().trim().max(180).optional(),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  trainRunId: z.number().int().positive().optional(),
});

export const simulatorPlatformChangeSchema = z.object({
  newPlatform: z.number().int().min(1).max(6),
  newGate: z.string().trim().max(20).optional(),
  stationCode: z.string().min(2).max(10).optional(),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  trainRunId: z.number().int().positive().optional(),
});

export const simulatorAdvanceSchema = z.object({
  deltaSimMinutes: z
    .number()
    .min(SIMULATOR_BOUNDS.minAdvanceMinutes)
    .max(SIMULATOR_BOUNDS.maxAdvanceMinutes),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
  trainRunId: z.number().int().positive().optional(),
});

export const simulationClockStartSchema = z
  .object({
    environment: z.enum(['LIVE', 'SANDBOX']).default('SANDBOX'),
    activeRunDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    speedMultiplier: z
      .number()
      .int()
      .min(SIMULATOR_BOUNDS.minSpeedMultiplier)
      .max(SIMULATOR_BOUNDS.maxSpeedMultiplier)
      .optional(),
    simMinutesSinceMidnight: z.number().min(0).max(1439).optional(),
  })
  .optional()
  .default({ environment: 'SANDBOX' });

export const simulationClockAdvanceSchema = z.object({
  environment: z.enum(['LIVE', 'SANDBOX']).default('SANDBOX'),
  deltaSimMinutes: z
    .number()
    .min(SIMULATOR_BOUNDS.minAdvanceMinutes)
    .max(SIMULATOR_BOUNDS.maxAdvanceMinutes),
});

export const simulationClockResetSchema = z
  .object({
    environment: z.enum(['LIVE', 'SANDBOX']).default('SANDBOX'),
    activeRunDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    simMinutesSinceMidnight: z.number().min(0).max(1439).optional(),
  })
  .optional()
  .default({ environment: 'SANDBOX' });

export const simulationClockSpeedSchema = z.object({
  environment: z.enum(['LIVE', 'SANDBOX']).default('SANDBOX'),
  speedMultiplier: z
    .number()
    .int()
    .min(SIMULATOR_BOUNDS.minSpeedMultiplier)
    .max(SIMULATOR_BOUNDS.maxSpeedMultiplier),
});

// 3A — Station Navigation Schemas
export const stationNavigationQuerySchema = z.object({
  fromNode: z.string().trim().min(1).max(48).optional(),
  checkpoint: z
    .enum([
      'NONE',
      'AT_ENTRANCE',
      'PASSED_SECURITY',
      'TICKET_VERIFIED',
      'AT_WAITING_AREA',
      'AT_BOARDING_GATE',
      'ON_PLATFORM',
      'AT_COACH',
      'BOARDED',
    ])
    .optional(),
  toPlatform: z.coerce.number().int().min(1).max(6).optional(),
  toNode: z.string().trim().min(1).max(48).optional(),
  coachCode: z.string().trim().min(1).max(10).optional(),
  stepFree: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  wheelchair: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === '1'),
  bookingId: z.string().uuid().optional(),
  trainRunId: z.coerce.number().int().positive().optional(),
});

export const stationEdgeUpdateSchema = z.object({
  isTemporarilyClosed: z.boolean().optional(),
  isOperational: z.boolean().optional(),
  closureReason: z.string().trim().max(200).nullable().optional(),
});

// 3B — Journey Orchestration Schemas
export const updateCheckpointSchema = z.object({
  checkpoint: z.enum([
    'AT_ENTRANCE',
    'PASSED_SECURITY',
    'TICKET_VERIFIED',
    'AT_WAITING_AREA',
    'AT_BOARDING_GATE',
    'ON_PLATFORM',
    'AT_COACH',
    'BOARDED',
  ]),
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
  clientUpdatedAt: z.string().datetime().optional(),
});

export const acknowledgeRecommendationSchema = z.object({
  idempotencyKey: z.string().trim().min(4).max(120).optional(),
});

// 3C — Journey Recovery Schemas
export const simulatorCancelRunSchema = z
  .object({
    reason: z.string().trim().min(3).max(200).optional(),
    runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    runMode: z.enum(['LIVE', 'SANDBOX']).optional(),
    trainRunId: z.number().int().positive().optional(),
  })
  .optional()
  .default({});

// 3F — Secure Journey Sharing Schemas
export const createShareLinkSchema = z.object({
  expiresInHours: z.coerce.number().min(0.25).max(48).default(6),
  label: z.string().trim().min(1).max(80).optional(),
});

// Native Android Push Notification Device Registration Schemas
export const pushDeviceRegisterSchema = z.object({
  fcmToken: z.string().trim().min(20).max(512),
  platform: z.enum(['android', 'ios', 'web']).default('android'),
  appVersion: z.string().trim().max(40).optional(),
  deviceModel: z.string().trim().max(120).optional(),
  osVersion: z.string().trim().max(40).optional(),
  notificationsPermissionGranted: z.boolean().optional(),
});

export const pushDeviceUnregisterSchema = z
  .object({
    fcmToken: z.string().trim().min(20).max(512).optional(),
  })
  .optional()
  .default({});
