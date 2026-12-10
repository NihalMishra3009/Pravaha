import type { AppNotification, BookingDetail, Station } from '../types/models';

export type NotificationNavigationTarget =
  | { kind: 'STATION_NAV'; stationCode?: string }
  | { kind: 'LIVE_JOURNEY'; bookingId?: string }
  | { kind: 'PLATFORM_BOARDING'; bookingId: string }
  | { kind: 'QR_TICKET'; bookingId: string }
  | { kind: 'UNAVAILABLE'; reasonKey: string }
  | { kind: 'NONE' };

/**
 * Counts active (non-stale) unread notifications consistently with backend NotificationService.
 */
export function computeUnreadNotificationCount(notifications: AppNotification[]): number {
  let count = 0;
  for (const n of notifications) {
    if (!n.isRead && !n.isStale) {
      count += 1;
    }
  }
  return count;
}

/**
 * Prepends an incoming realtime notification only if its ID is not already present,
 * returning the same array reference on duplicates so state/renders remain stable.
 */
export function mergeIncomingNotification(
  list: AppNotification[],
  incoming: AppNotification
): { notifications: AppNotification[]; inserted: boolean; unreadCount: number } {
  if (list.some((n) => n.id === incoming.id)) {
    return {
      notifications: list,
      inserted: false,
      unreadCount: computeUnreadNotificationCount(list),
    };
  }
  const notifications = [incoming, ...list];
  return {
    notifications,
    inserted: true,
    unreadCount: computeUnreadNotificationCount(notifications),
  };
}

/**
 * Marks a single notification read if found and unread, returning updated list and exact unread count.
 */
export function markNotificationReadInList(
  list: AppNotification[],
  id: string
): { notifications: AppNotification[]; changed: boolean; unreadCount: number } {
  let changed = false;
  const notifications = list.map((n) => {
    if (n.id === id && !n.isRead) {
      changed = true;
      return { ...n, isRead: true };
    }
    return n;
  });
  return {
    notifications: changed ? notifications : list,
    changed,
    unreadCount: computeUnreadNotificationCount(changed ? notifications : list),
  };
}

/**
 * Marks all notifications read in the list and returns unread count = 0.
 */
export function markAllNotificationsReadInList(list: AppNotification[]): {
  notifications: AppNotification[];
  changed: boolean;
  unreadCount: number;
} {
  let changed = false;
  const notifications = list.map((n) => {
    if (!n.isRead) {
      changed = true;
      return { ...n, isRead: true };
    }
    return n;
  });
  return {
    notifications: changed ? notifications : list,
    changed,
    unreadCount: 0,
  };
}

/**
 * Resolves a safe navigation destination for a notification based on its action payload,
 * booking reference, and currently known bookings/stations.
 */
export function resolveNotificationNavigationTarget(
  n: AppNotification,
  context: { bookings: BookingDetail[]; stations: Station[] }
): NotificationNavigationTarget {
  const actionType = n.action?.type;
  const rawStationCode =
    typeof n.action?.params?.stationCode === 'string'
      ? n.action.params.stationCode.trim().toUpperCase()
      : undefined;
  const validStationCode =
    rawStationCode && context.stations.some((s) => s.code.toUpperCase() === rawStationCode)
      ? rawStationCode
      : undefined;

  const targetBookingId =
    (typeof n.action?.params?.bookingId === 'string' && n.action.params.bookingId.trim()
      ? n.action.params.bookingId.trim()
      : n.bookingId) ?? undefined;

  const hasKnownBookings = context.bookings.length > 0;
  const bookingExists = targetBookingId
    ? !hasKnownBookings || context.bookings.some((b) => b.id === targetBookingId)
    : false;

  if (actionType === 'NONE') {
    return { kind: 'NONE' };
  }

  if (actionType === 'OPEN_STATION_NAV') {
    return { kind: 'STATION_NAV', stationCode: validStationCode };
  }

  if (actionType === 'OPEN_RECOVERY_OFFER' || actionType === 'OPEN_LIVE_JOURNEY') {
    if (targetBookingId && !bookingExists) {
      return { kind: 'UNAVAILABLE', reasonKey: 'notifications.destinationUnavailable' };
    }
    return { kind: 'LIVE_JOURNEY', bookingId: targetBookingId };
  }

  if (actionType === 'OPEN_PLATFORM_BOARDING') {
    if (!targetBookingId || !bookingExists) {
      return { kind: 'UNAVAILABLE', reasonKey: 'notifications.destinationUnavailable' };
    }
    return { kind: 'PLATFORM_BOARDING', bookingId: targetBookingId };
  }

  if (actionType === 'OPEN_TICKET_QR') {
    if (!targetBookingId || !bookingExists) {
      return { kind: 'UNAVAILABLE', reasonKey: 'notifications.destinationUnavailable' };
    }
    return { kind: 'QR_TICKET', bookingId: targetBookingId };
  }

  if (n.bookingId) {
    if (!bookingExists) {
      return { kind: 'UNAVAILABLE', reasonKey: 'notifications.destinationUnavailable' };
    }
    if (
      n.eventType === 'PASSENGER_BOARDED' ||
      n.eventType === 'DESTINATION_APPROACHING' ||
      n.eventType === 'JOURNEY_COMPLETED' ||
      n.eventType === 'TRAIN_CANCELLED' ||
      n.eventType === 'RECOVERY_OFFERED'
    ) {
      return { kind: 'LIVE_JOURNEY', bookingId: n.bookingId };
    }
    if (
      n.eventType === 'BOARDING_STARTED' ||
      n.eventType === 'PLATFORM_CHANGED' ||
      n.eventType === 'BOARDING_CLOSING_SOON'
    ) {
      return { kind: 'PLATFORM_BOARDING', bookingId: n.bookingId };
    }
    return { kind: 'QR_TICKET', bookingId: n.bookingId };
  }

  return { kind: 'NONE' };
}
