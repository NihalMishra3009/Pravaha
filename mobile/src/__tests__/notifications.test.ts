import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  extractTapPayload,
  markPushTapHandledOnce,
  parseDeepLinkPayload,
  resetHandledPushTapsForTests,
  resolvePushTapDestination,
} from '../services/notificationDeepLink';
import {
  computeUnreadNotificationCount,
  markAllNotificationsReadInList,
  markNotificationReadInList,
  mergeIncomingNotification,
  resolveNotificationNavigationTarget,
} from '../services/notificationUtils';
import type { AppNotification, BookingDetail, Station } from '../types/models';

function makeNotif(overrides?: Partial<AppNotification>): AppNotification {
  return {
    id: 'n-1',
    bookingId: 'bk-1',
    trainId: 1,
    trainRunId: 10,
    eventType: 'BOARDING_STARTED',
    priority: 'HIGH',
    title: 'Boarding Open • Train 89101',
    body: 'Platform 1 (G-BKC-1) is now open.',
    metadata: {},
    action: null,
    isRead: false,
    isStale: false,
    createdAt: '2026-12-09T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 1 — Notification State Consistency & Safe Navigation', () => {
  it('counts only non-stale unread notifications and ignores duplicates', () => {
    const n1 = makeNotif({ id: 'n-1', isRead: false, isStale: false });
    const n2 = makeNotif({ id: 'n-2', isRead: true, isStale: false });
    const n3 = makeNotif({ id: 'n-3', isRead: false, isStale: true });

    assert.equal(computeUnreadNotificationCount([n1, n2, n3]), 1);

    const dup = mergeIncomingNotification([n1, n2, n3], n1);
    assert.equal(dup.inserted, false);
    assert.equal(dup.notifications.length, 3);
    assert.equal(dup.unreadCount, 1);

    const fresh = makeNotif({ id: 'n-4', isRead: false, isStale: false });
    const added = mergeIncomingNotification([n1, n2, n3], fresh);
    assert.equal(added.inserted, true);
    assert.equal(added.notifications[0].id, 'n-4');
    assert.equal(added.unreadCount, 2);
  });

  it('updates unreadCount accurately when marking single or all notifications read', () => {
    const n1 = makeNotif({ id: 'n-1', isRead: false });
    const n2 = makeNotif({ id: 'n-2', isRead: false });
    const n3 = makeNotif({ id: 'n-3', isRead: true });

    // Marking an already-read notification does not double-decrement unreadCount
    const unchanged = markNotificationReadInList([n1, n2, n3], 'n-3');
    assert.equal(unchanged.changed, false);
    assert.equal(unchanged.unreadCount, 2);

    const step1 = markNotificationReadInList([n1, n2, n3], 'n-1');
    assert.equal(step1.changed, true);
    assert.equal(step1.unreadCount, 1);

    const allRead = markAllNotificationsReadInList(step1.notifications);
    assert.equal(allRead.changed, true);
    assert.equal(allRead.unreadCount, 0);
    assert.equal(allRead.notifications.every((n) => n.isRead), true);
  });

  it('resolves valid notification destinations and rejects stale/missing booking targets safely', () => {
    const bookings = [{ id: 'bk-1' } as BookingDetail];
    const stations = [{ code: 'MUM' } as Station, { code: 'SBR' } as Station];

    assert.deepEqual(
      resolveNotificationNavigationTarget(
        makeNotif({
          action: { type: 'OPEN_STATION_NAV', labelKey: 'nav', params: { stationCode: 'sbr' } },
        }),
        { bookings, stations }
      ),
      { kind: 'STATION_NAV', stationCode: 'SBR' }
    );

    assert.deepEqual(
      resolveNotificationNavigationTarget(
        makeNotif({
          action: { type: 'OPEN_PLATFORM_BOARDING', labelKey: 'board', params: { bookingId: 'bk-1' } },
        }),
        { bookings, stations }
      ),
      { kind: 'PLATFORM_BOARDING', bookingId: 'bk-1' }
    );

    assert.deepEqual(
      resolveNotificationNavigationTarget(
        makeNotif({
          bookingId: 'bk-missing',
          action: { type: 'OPEN_TICKET_QR', labelKey: 'qr', params: { bookingId: 'bk-missing' } },
        }),
        { bookings, stations }
      ),
      { kind: 'UNAVAILABLE', reasonKey: 'notifications.destinationUnavailable' }
    );

    assert.deepEqual(
      resolveNotificationNavigationTarget(
        makeNotif({
          bookingId: null,
          eventType: 'ANNOUNCEMENT',
          action: { type: 'NONE', labelKey: 'none', params: {} },
        }),
        { bookings, stations }
      ),
      { kind: 'NONE' }
    );
  });

  it('routes native FCM notification taps & deep links accurately, deduplicates taps, and wires manifest/background handlers', () => {
    resetHandledPushTapsForTests();
    const bookings = [{ id: 'bk-confirm-1' } as BookingDetail];
    const stations = [{ code: 'MUM' } as Station, { code: 'SBR' } as Station];

    const confirmPayload = extractTapPayload({
      notificationId: 'n-confirm-1',
      bookingId: 'bk-confirm-1',
      eventType: 'BOOKING_CONFIRMED',
      deepLink: 'pravaha://booking/bk-confirm-1',
    });
    assert.ok(confirmPayload);
    assert.deepEqual(
      resolvePushTapDestination(confirmPayload, { bookings, stations }),
      { kind: 'BOOKING_CONFIRMATION', bookingId: 'bk-confirm-1', notificationId: 'n-confirm-1' }
    );

    // Duplicate tap for same notificationId must be ignored so duplicate screens do not open
    assert.equal(markPushTapHandledOnce(confirmPayload), true);
    assert.equal(markPushTapHandledOnce(confirmPayload), false);

    // Custom deep link URL resolves to BookingConfirmation
    const parsedLink = parseDeepLinkPayload('pravaha://booking/bk-confirm-1');
    assert.ok(parsedLink);
    assert.deepEqual(
      resolvePushTapDestination(parsedLink, { bookings, stations }),
      { kind: 'BOOKING_CONFIRMATION', bookingId: 'bk-confirm-1', notificationId: undefined }
    );

    // Unavailable/unknown booking falls back safely
    assert.deepEqual(
      resolvePushTapDestination(
        { bookingId: 'bk-other-user', eventType: 'BOOKING_CONFIRMED', notificationId: 'n-other' },
        { bookings, stations }
      ),
      { kind: 'UNAVAILABLE', notificationId: 'n-other' }
    );

    // Manifest declares POST_NOTIFICATIONS + location + Firebase defaults cleanly
    const manifest = fs.readFileSync(
      path.resolve(__dirname, '../../android/app/src/main/AndroidManifest.xml'),
      'utf8'
    );
    assert.ok(manifest.includes('android.permission.POST_NOTIFICATIONS'));
    assert.ok(manifest.includes('android.permission.ACCESS_FINE_LOCATION'));
    assert.ok(manifest.includes('android.permission.ACCESS_COARSE_LOCATION'));
    assert.ok(manifest.includes('com.google.firebase.messaging.default_notification_channel_id'));

    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../../index.ts'), 'utf8');
    assert.ok(indexSrc.includes('registerBackgroundPushHandlers()'));

    const pushSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/pushNotifications.ts'),
      'utf8'
    );
    assert.ok(pushSrc.includes('mod?.getMessaging'));
    assert.ok(pushSrc.includes('booking_updates'));
    assert.ok(pushSrc.includes('journey_alerts'));
    assert.ok(pushSrc.includes('boarding_reminders'));
    assert.ok(pushSrc.includes('service_disruptions'));
  });
});
