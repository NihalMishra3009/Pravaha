import type {
  JourneyOrchestrationSnapshot,
  JourneyRecommendationDto,
  JourneyRecoveryOfferDto,
  JourneyShareLinkDto,
  PassengerCheckpoint,
  RunMode,
  SimulationClockDto,
  StationNavigationRouteResponse,
  StationNavEdgeDto,
  StationNavNodeDto,
} from '@pravaha/contracts';
import { API_BASE_URL } from '../config/api';
import { shouldTriggerUnauthorizedLogout } from './authGuard';
import {
  AccessibilityPrefs,
  AppNotification,
  BookingDetail,
  CoachClass,
  CoachLayout,
  LanguageCode,
  NotificationPrefs,
  SimulationStateSnapshot,
  Station,
  TrainSearchResult,
  UserProfile,
} from '../types/models';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly retryAfterSeconds?: number;
  public readonly remainingAttempts?: number;
  constructor(
    message: string,
    status: number,
    code?: string,
    retryAfterSeconds?: number,
    remainingAttempts?: number
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.remainingAttempts = remainingAttempts;
  }
}

const DEFAULT_REQUEST_TIMEOUT_MS = 10000;

export type TokenProvider = (forceRefresh?: boolean) => Promise<string | null>;

class MahsrApiClient {
  private token: string | null = null;
  private tokenProvider: TokenProvider | null = null;
  private onUnauthorized: (() => void) | null = null;

  setToken(token: string | null) {
    this.token = token;
  }

  setTokenProvider(provider: TokenProvider | null) {
    this.tokenProvider = provider;
  }

  setUnauthorizedHandler(handler: (() => void) | null) {
    this.onUnauthorized = handler;
  }

  private async request<T>(
    path: string,
    options: RequestInit & { timeoutMs?: number } = {},
    retriedWithFreshToken = false
  ): Promise<T> {
    const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal: externalSignal, ...fetchOptions } =
      options;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(fetchOptions.headers as Record<string, string> | undefined),
    };

    let effectiveToken = this.token;
    if (this.tokenProvider) {
      try {
        const dynamicToken = await this.tokenProvider(retriedWithFreshToken);
        if (dynamicToken) {
          effectiveToken = dynamicToken;
        }
      } catch {
        // Offline or transient refresh issue: retain cached token without forcing logout
      }
    }

    const hadToken = Boolean(effectiveToken);
    if (effectiveToken) {
      headers.Authorization = `Bearer ${effectiveToken}`;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let didTimeout = false;
    const onExternalAbort = () => controller?.abort();
    if (externalSignal && controller) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort);
      }
    }
    const timer =
      controller && timeoutMs > 0
        ? setTimeout(() => {
            didTimeout = true;
            controller.abort();
          }, timeoutMs)
        : null;

    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}${path}`, {
        ...fetchOptions,
        headers,
        signal: controller ? controller.signal : externalSignal,
      });
    } catch (err) {
      if (didTimeout) {
        throw new ApiError(
          'Request timed out. Server unreachable.',
          408,
          'REQUEST_TIMEOUT'
        );
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      if (externalSignal && controller) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { error: text || 'Unexpected server response' };
    }

    if (!res.ok) {
      // If a Clerk session token expired in transit, refresh once before invalidating session
      if (
        res.status === 401 &&
        !retriedWithFreshToken &&
        this.tokenProvider &&
        shouldTriggerUnauthorizedLogout({ status: res.status, hadToken, path })
      ) {
        try {
          const refreshedToken = await this.tokenProvider(true);
          if (refreshedToken && refreshedToken !== effectiveToken) {
            return this.request<T>(path, options, true);
          }
        } catch {
          // Fall through to unauthorized handling only if refresh also failed cleanly
        }
      }

      if (
        shouldTriggerUnauthorizedLogout({ status: res.status, hadToken, path }) &&
        this.onUnauthorized
      ) {
        this.onUnauthorized();
      }
      throw new ApiError(
        (json.error as string) || `Request failed (${res.status})`,
        res.status,
        typeof json.code === 'string' ? json.code : undefined,
        typeof json.retryAfterSeconds === 'number' ? json.retryAfterSeconds : undefined,
        typeof json.remainingAttempts === 'number' ? json.remainingAttempts : undefined
      );
    }

    return json as T;
  }

  // Auth
  login(email: string, password: string) {
    return this.request<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  register(payload: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    preferredLanguage?: LanguageCode;
  }) {
    return this.request<{ token: string; user: UserProfile }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  guestSession(fullName?: string, preferredLanguage: LanguageCode = 'en') {
    return this.request<{ token: string; user: UserProfile }>('/api/auth/guest', {
      method: 'POST',
      body: JSON.stringify({ fullName, preferredLanguage }),
    });
  }

  getOtpStatus() {
    return this.request<{ smsConfigured: boolean; provider: string }>(
      '/api/auth/otp/status'
    );
  }

  requestPhoneOtp(phone: string) {
    return this.request<{
      sent: boolean;
      expiresInSeconds: number;
      resendCooldownSeconds: number;
    }>('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ phone }),
    });
  }

  verifyPhoneOtp(payload: {
    phone: string;
    otp: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    return this.request<{ token: string; user: UserProfile }>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  authenticateWithFirebasePhone(payload: {
    idToken: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    return this.request<{ token: string; user: UserProfile; authProvider: 'firebase' }>(
      '/api/auth/firebase-phone',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  getEmailOtpStatus() {
    return this.request<{ emailConfigured: boolean; provider: string }>(
      '/api/auth/email-otp/status'
    );
  }

  requestEmailOtp(email: string) {
    return this.request<{
      sent: boolean;
      expiresInSeconds: number;
      resendCooldownSeconds: number;
    }>('/api/auth/email-otp/request', {
      method: 'POST',
      timeoutMs: 15000,
      body: JSON.stringify({ email }),
    });
  }

  verifyEmailOtp(payload: {
    email: string;
    otp: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    return this.request<{ token: string; user: UserProfile }>('/api/auth/email-otp/verify', {
      method: 'POST',
      timeoutMs: 15000,
      body: JSON.stringify(payload),
    });
  }

  authenticateWithGoogle(payload: {
    idToken: string;
    preferredLanguage?: LanguageCode;
  }) {
    return this.request<{ token: string; user: UserProfile; authProvider: 'google' }>(
      '/api/auth/google',
      {
        method: 'POST',
        timeoutMs: 15000,
        body: JSON.stringify(payload),
      }
    );
  }

  getMe(timeoutMs?: number) {
    return this.request<{ user: UserProfile }>('/api/auth/me', { timeoutMs });
  }

  updatePreferences(payload: {
    fullName?: string;
    phone?: string;
    preferredLanguage?: LanguageCode;
    notificationPrefs?: Partial<NotificationPrefs>;
    accessibilityPrefs?: Partial<AccessibilityPrefs>;
    clientUpdatedAt?: string;
  }) {
    return this.request<{ user: UserProfile }>('/api/auth/preferences', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  // Stations
  getStations(timeoutMs?: number) {
    return this.request<{ stations: Station[] }>('/api/stations', { timeoutMs });
  }

  getStation(code: string) {
    return this.request<{ station: Station }>(`/api/stations/${code}`);
  }

  // Trains
  searchTrains(params: {
    from: string;
    to: string;
    date: string;
    passengers: number;
    serviceType?: string;
  }) {
    const qs = new URLSearchParams({
      from: params.from,
      to: params.to,
      date: params.date,
      passengers: String(params.passengers),
      ...(params.serviceType ? { serviceType: params.serviceType } : {}),
    });
    return this.request<{ trains: TrainSearchResult[] }>(`/api/trains/search?${qs.toString()}`);
  }

  getTrainSchedule(scheduleId: number) {
    return this.request<{ schedule: Record<string, unknown> }>(`/api/trains/${scheduleId}`);
  }

  getSeatMap(scheduleId: number, date: string, fromCode?: string, toCode?: string) {
    const qs = new URLSearchParams({ date });
    if (fromCode) qs.set('from', fromCode);
    if (toCode) qs.set('to', toCode);
    return this.request<{ scheduleId: number; travelDate: string; coaches: CoachLayout[] }>(
      `/api/trains/${scheduleId}/seats?${qs.toString()}`
    );
  }

  // Bookings
  lockSeats(
    scheduleId: number,
    travelDate: string,
    seatIds: number[],
    originCode?: string,
    destinationCode?: string
  ) {
    return this.request<{ locked: boolean; seatIds: number[]; expiresInSeconds: number }>(
      '/api/bookings/lock-seats',
      {
        method: 'POST',
        body: JSON.stringify({
          scheduleId,
          travelDate,
          seatIds,
          ...(originCode ? { originCode } : {}),
          ...(destinationCode ? { destinationCode } : {}),
        }),
      }
    );
  }

  createBooking(payload: {
    scheduleId: number;
    originCode: string;
    destinationCode: string;
    travelDate: string;
    coachClass: CoachClass;
    idempotencyKey?: string;
    passengers: Array<{
      fullName: string;
      age: number;
      gender: 'MALE' | 'FEMALE' | 'OTHER';
      idType: 'AADHAAR' | 'PASSPORT' | 'PAN' | 'DRIVING_LICENSE';
      idLast4: string;
      seatId: number;
      accessibilityNeed?: boolean;
    }>;
  }) {
    return this.request<{ booking: BookingDetail }>('/api/bookings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  getReplayEvents(afterSeq: number) {
    return this.request<{
      latestSeq: number;
      events: Array<{
        eventId?: string;
        eventSeq?: number;
        eventType: string;
        scheduleId?: number;
        trainRunId?: number;
        timestamp: string;
        payload: Record<string, unknown>;
      }>;
    }>(`/api/realtime/events?afterSeq=${Math.max(0, afterSeq)}`);
  }

  getBookings() {
    return this.request<{ bookings: BookingDetail[] }>('/api/bookings');
  }

  getBooking(bookingId: string) {
    return this.request<{ booking: BookingDetail }>(`/api/bookings/${bookingId}`);
  }

  arriveAtStation(bookingId: string) {
    return this.request<{ booking: BookingDetail }>(`/api/bookings/${bookingId}/arrive-station`, {
      method: 'POST',
    });
  }

  cancelBooking(bookingId: string) {
    return this.request<{ booking: BookingDetail }>(`/api/bookings/${bookingId}/cancel`, {
      method: 'POST',
    });
  }

  requestAssistance(bookingId: string, note: string, idempotencyKey?: string) {
    return this.request<{ booking: BookingDetail }>(`/api/bookings/${bookingId}/assistance`, {
      method: 'POST',
      body: JSON.stringify({ note, ...(idempotencyKey ? { idempotencyKey } : {}) }),
    });
  }

  // 3A — Dynamic Station Navigation
  getStationNavigationGraph(stationCode: string) {
    return this.request<{
      stationId: number;
      stationCode: string;
      stationName: string;
      isUnderground: boolean;
      isIllustrativeLayout: boolean;
      nodes: StationNavNodeDto[];
      edges: StationNavEdgeDto[];
    }>(`/api/stations/${stationCode}/navigation/graph`);
  }

  getStationNavigationRoute(
    stationCode: string,
    params: {
      fromNode?: string;
      checkpoint?: PassengerCheckpoint;
      toPlatform?: number;
      coachCode?: string;
      stepFree?: boolean;
      wheelchair?: boolean;
      bookingId?: string;
      trainRunId?: number;
    }
  ) {
    const qs = new URLSearchParams();
    if (params.fromNode) qs.set('fromNode', params.fromNode);
    if (params.checkpoint) qs.set('checkpoint', params.checkpoint);
    if (params.toPlatform) qs.set('toPlatform', String(params.toPlatform));
    if (params.coachCode) qs.set('coachCode', params.coachCode);
    if (params.stepFree !== undefined) qs.set('stepFree', String(params.stepFree));
    if (params.wheelchair !== undefined) qs.set('wheelchair', String(params.wheelchair));
    if (params.bookingId) qs.set('bookingId', params.bookingId);
    if (params.trainRunId) qs.set('trainRunId', String(params.trainRunId));
    return this.request<StationNavigationRouteResponse>(
      `/api/stations/${stationCode}/navigation?${qs.toString()}`
    );
  }

  // 3B — Journey Orchestration
  getBookingOrchestration(bookingId: string) {
    return this.request<{ orchestration: JourneyOrchestrationSnapshot }>(
      `/api/bookings/${bookingId}/orchestration`
    );
  }

  updateBookingCheckpoint(
    bookingId: string,
    checkpoint: Exclude<PassengerCheckpoint, 'NONE'>,
    idempotencyKey?: string,
    clientUpdatedAt?: string
  ) {
    return this.request<{ orchestration: JourneyOrchestrationSnapshot }>(
      `/api/bookings/${bookingId}/checkpoint`,
      {
        method: 'POST',
        body: JSON.stringify({
          checkpoint,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...(clientUpdatedAt ? { clientUpdatedAt } : {}),
        }),
      }
    );
  }

  acknowledgeRecommendation(recommendationId: string, idempotencyKey?: string) {
    return this.request<{ recommendation: JourneyRecommendationDto }>(
      `/api/orchestration/recommendations/${recommendationId}/acknowledge`,
      {
        method: 'POST',
        body: JSON.stringify(idempotencyKey ? { idempotencyKey } : {}),
      }
    );
  }

  // 3C — Journey Recovery
  getRecoveryOptions(bookingId: string) {
    return this.request<{ disruptionsDetected: string[]; offers: JourneyRecoveryOfferDto[] }>(
      `/api/bookings/${bookingId}/recovery`
    );
  }

  acceptRecoveryOffer(offerId: string) {
    return this.request<{ offer: JourneyRecoveryOfferDto; replacementBooking: BookingDetail }>(
      `/api/recovery/offers/${offerId}/accept`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  }

  requestRecoveryAssistance(offerId: string, note?: string) {
    return this.request<{ offer: JourneyRecoveryOfferDto }>(
      `/api/recovery/offers/${offerId}/request-assistance`,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      }
    );
  }

  // 3F — Secure Journey Sharing
  createShareLink(bookingId: string, expiresInHours = 6, label?: string) {
    return this.request<{
      shareLink: JourneyShareLinkDto;
      shareToken: string;
      shareUrl: string;
      isLocalDevUrl?: boolean;
      urlGuidance?: string;
    }>(
      `/api/bookings/${bookingId}/share-links`,
      {
        method: 'POST',
        body: JSON.stringify({ expiresInHours, ...(label ? { label } : {}) }),
      }
    );
  }

  listShareLinks(bookingId: string) {
    return this.request<{ shareLinks: JourneyShareLinkDto[] }>(
      `/api/bookings/${bookingId}/share-links`
    );
  }

  revokeShareLink(shareLinkId: string) {
    return this.request<{ shareLink: JourneyShareLinkDto }>(
      `/api/share-links/${shareLinkId}`,
      {
        method: 'DELETE',
      }
    );
  }

  // Tickets
  validateQrTicket(qrPayload: string) {
    return this.request<{ valid: boolean; reason?: string; ticket?: Record<string, unknown> }>(
      '/api/tickets/validate',
      {
        method: 'POST',
        body: JSON.stringify({ qrPayload }),
      }
    );
  }

  // Notifications
  getNotifications() {
    return this.request<{ unreadCount: number; notifications: AppNotification[] }>(
      '/api/notifications'
    );
  }

  markNotificationRead(id: string) {
    return this.request<{ success: boolean }>(`/api/notifications/${id}/read`, {
      method: 'PATCH',
    });
  }

  markAllNotificationsRead() {
    return this.request<{ success: boolean }>('/api/notifications/read-all', {
      method: 'POST',
    });
  }

  getPushStatus() {
    return this.request<{
      fcmConfigured: boolean;
      projectId: string;
      reason: string | null;
      activeDeviceCount: number;
      permissionDeniedDeviceCount: number;
      scheduledPendingCount: number;
      recentDeliveries: Array<{
        status: string;
        channelId: string;
        errorCode: string | null;
        createdAt: string;
      }>;
    }>('/api/notifications/push-status');
  }

  registerPushDevice(payload: {
    fcmToken: string;
    platform: 'android' | 'ios' | 'web';
    appVersion?: string;
    deviceModel?: string;
    osVersion?: string;
    notificationsPermissionGranted?: boolean;
  }) {
    return this.request<{
      registered: boolean;
      deviceId: string;
      tokenSuffix: string;
    }>('/api/notifications/devices/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  unregisterPushDevice(fcmToken?: string) {
    return this.request<{ deactivatedCount: number }>('/api/notifications/devices/unregister', {
      method: 'POST',
      body: JSON.stringify(fcmToken ? { fcmToken } : {}),
    });
  }

  triggerTestPush() {
    return this.request<{
      notificationId: string | null;
      pushStatus: {
        fcmConfigured: boolean;
        projectId: string;
        reason: string | null;
        activeDeviceCount: number;
      };
    }>('/api/notifications/test-push', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // Simulator (read-only status for passenger live telemetry & centralized clock)
  getSimulatorStatus(
    scheduleId: number,
    scope?: { trainRunId?: number; runDate?: string; runMode?: RunMode }
  ) {
    const qs = new URLSearchParams();
    if (scope?.trainRunId) qs.set('trainRunId', String(scope.trainRunId));
    if (scope?.runDate) qs.set('runDate', scope.runDate);
    if (scope?.runMode) qs.set('runMode', scope.runMode);
    const queryStr = qs.toString();
    return this.request<{ simulation: SimulationStateSnapshot; recentEvents: unknown[] }>(
      `/api/simulator/status/${scheduleId}${queryStr ? `?${queryStr}` : ''}`
    );
  }

  getSimulationClock(environment: RunMode = 'LIVE') {
    return this.request<{ clock: SimulationClockDto }>(
      `/api/simulator/clock?environment=${environment}`
    );
  }
}

export const apiClient = new MahsrApiClient();
