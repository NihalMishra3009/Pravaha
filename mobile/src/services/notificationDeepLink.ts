import type { BookingDetail, Station } from '../types/models';
import { resolveNotificationNavigationTarget } from './notificationUtils';

function loadAsyncStorage(): {
  getItem: (k: string) => Promise<string | null>;
  setItem: (k: string, v: string) => Promise<void>;
  removeItem: (k: string) => Promise<void>;
} | null {
  try {
    const mod = require('@react-native-async-storage/async-storage');
    return mod?.default ?? mod;
  } catch {
    return null;
  }
}

export type PushTapTarget =
  | { kind: 'BOOKING_CONFIRMATION'; bookingId: string; notificationId?: string }
  | { kind: 'PLATFORM_BOARDING'; bookingId: string; notificationId?: string }
  | { kind: 'QR_TICKET'; bookingId: string; notificationId?: string }
  | { kind: 'LIVE_JOURNEY'; bookingId?: string; notificationId?: string }
  | { kind: 'STATION_NAV'; stationCode?: string; notificationId?: string }
  | { kind: 'NOTIFICATION_CENTRE'; notificationId?: string }
  | { kind: 'UNAVAILABLE'; notificationId?: string };

const PENDING_TAP_STORAGE_KEY = '@pravaha/pending_push_tap_v1';
const handledTapKeys = new Set<string>();

export interface RawPushTapPayload {
  notificationId?: string;
  bookingId?: string;
  eventType?: string;
  actionType?: string;
  stationCode?: string;
  deepLink?: string;
}

export function extractTapPayload(
  rawData?: Record<string, unknown> | null
): RawPushTapPayload | null {
  if (!rawData || typeof rawData !== 'object') return null;
  const notificationId =
    typeof rawData.notificationId === 'string' ? rawData.notificationId.trim() : undefined;
  const bookingId =
    typeof rawData.bookingId === 'string' && rawData.bookingId.trim()
      ? rawData.bookingId.trim()
      : undefined;
  const eventType =
    typeof rawData.eventType === 'string' && rawData.eventType.trim()
      ? rawData.eventType.trim()
      : undefined;
  const actionType =
    typeof rawData.actionType === 'string' && rawData.actionType.trim()
      ? rawData.actionType.trim()
      : undefined;
  const stationCode =
    typeof rawData.stationCode === 'string' && rawData.stationCode.trim()
      ? rawData.stationCode.trim().toUpperCase()
      : undefined;
  const deepLink =
    typeof rawData.deepLink === 'string' && rawData.deepLink.trim()
      ? rawData.deepLink.trim()
      : undefined;

  if (!notificationId && !bookingId && !eventType && !deepLink && !stationCode) {
    return null;
  }
  return { notificationId, bookingId, eventType, actionType, stationCode, deepLink };
}

export function parseDeepLinkPayload(url: string): RawPushTapPayload | null {
  const cleaned = url.trim();
  const bookingMatch = /^pravaha:\/\/booking\/([^/?#]+)/i.exec(cleaned);
  if (bookingMatch) {
    return {
      bookingId: bookingMatch[1],
      eventType: 'BOOKING_CONFIRMED',
      deepLink: cleaned,
    };
  }
  const stationMatch = /^pravaha:\/\/station(?:\/([^/?#]+))?/i.exec(cleaned);
  if (stationMatch) {
    return {
      actionType: 'OPEN_STATION_NAV',
      stationCode: stationMatch[1] ? stationMatch[1].toUpperCase() : undefined,
      deepLink: cleaned,
    };
  }
  const liveMatch = /^pravaha:\/\/live(?:-journey)?(?:\/([^/?#]+))?/i.exec(cleaned);
  if (liveMatch) {
    return {
      actionType: 'OPEN_LIVE_JOURNEY',
      ...(liveMatch[1] ? { bookingId: liveMatch[1] } : {}),
      deepLink: cleaned,
    };
  }
  if (/^pravaha:\/\/notifications/i.test(cleaned)) {
    return { deepLink: cleaned };
  }
  return null;
}

export async function persistPendingPushTap(payload: RawPushTapPayload): Promise<void> {
  const storage = loadAsyncStorage();
  if (!storage) return;
  await storage.setItem(PENDING_TAP_STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
}

export async function consumePendingPushTap(): Promise<RawPushTapPayload | null> {
  const storage = loadAsyncStorage();
  if (!storage) return null;
  try {
    const raw = await storage.getItem(PENDING_TAP_STORAGE_KEY);
    if (!raw) return null;
    await storage.removeItem(PENDING_TAP_STORAGE_KEY);
    return JSON.parse(raw) as RawPushTapPayload;
  } catch {
    return null;
  }
}

export function markPushTapHandledOnce(payload: RawPushTapPayload): boolean {
  const dedupeKey =
    payload.notificationId ||
    `${payload.eventType || 'EVENT'}:${payload.bookingId || 'NONE'}:${payload.stationCode || ''}`;
  if (handledTapKeys.has(dedupeKey)) {
    return false;
  }
  handledTapKeys.add(dedupeKey);
  if (handledTapKeys.size > 100) {
    const first = handledTapKeys.values().next().value;
    if (first) handledTapKeys.delete(first);
  }
  return true;
}

export function resetHandledPushTapsForTests(): void {
  handledTapKeys.clear();
}

export function resolvePushTapDestination(
  payload: RawPushTapPayload,
  context: { bookings: BookingDetail[]; stations: Station[] }
): PushTapTarget {
  const notificationId = payload.notificationId;
  const bookingId = payload.bookingId;
  const hasKnownBookings = context.bookings.length > 0;
  const bookingExists = bookingId
    ? !hasKnownBookings || context.bookings.some((b) => b.id === bookingId)
    : false;

  if (bookingId && !bookingExists) {
    return { kind: 'UNAVAILABLE', notificationId };
  }

  if (
    bookingId &&
    (payload.eventType === 'BOOKING_CONFIRMED' || payload.eventType === 'PAYMENT_CONFIRMED')
  ) {
    return { kind: 'BOOKING_CONFIRMATION', bookingId, notificationId };
  }

  if (payload.eventType === 'BOOKING_CANCELLED') {
    return { kind: 'NOTIFICATION_CENTRE', notificationId };
  }

  const mapped = resolveNotificationNavigationTarget(
    {
      id: notificationId ?? 'push-tap',
      bookingId: bookingId ?? null,
      trainId: null,
      eventType: payload.eventType ?? 'BOOKING_CONFIRMED',
      priority: 'HIGH',
      title: '',
      body: '',
      metadata: {},
      isRead: false,
      isStale: false,
      createdAt: new Date().toISOString(),
      action: payload.actionType
        ? {
            type: payload.actionType as NonNullable<
              Parameters<typeof resolveNotificationNavigationTarget>[0]['action']
            >['type'],
            labelKey: 'action.view_details',
            params: {
              ...(bookingId ? { bookingId } : {}),
              ...(payload.stationCode ? { stationCode: payload.stationCode } : {}),
            },
          }
        : undefined,
    },
    context
  );

  switch (mapped.kind) {
    case 'PLATFORM_BOARDING':
      return { kind: 'PLATFORM_BOARDING', bookingId: mapped.bookingId, notificationId };
    case 'QR_TICKET':
      return { kind: 'QR_TICKET', bookingId: mapped.bookingId, notificationId };
    case 'LIVE_JOURNEY':
      return { kind: 'LIVE_JOURNEY', bookingId: mapped.bookingId, notificationId };
    case 'STATION_NAV':
      return { kind: 'STATION_NAV', stationCode: mapped.stationCode, notificationId };
    case 'UNAVAILABLE':
      return { kind: 'UNAVAILABLE', notificationId };
    default:
      return bookingId
        ? { kind: 'PLATFORM_BOARDING', bookingId, notificationId }
        : { kind: 'NOTIFICATION_CENTRE', notificationId };
  }
}

export function isNativeDeepLinkPlatform(): boolean {
  try {
    const { Platform } = require('react-native') as { Platform?: { OS?: string } };
    return Platform?.OS === 'android' || Platform?.OS === 'ios';
  } catch {
    return false;
  }
}
