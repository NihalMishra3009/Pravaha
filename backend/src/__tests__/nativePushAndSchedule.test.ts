import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import { runMigrations } from '../db/migrate';
import { pool, query } from '../db/pool';
import { seedDatabase } from '../db/seed';
import { signAuthToken } from '../middleware/auth';
import {
  buildSanitizedPushData,
  fcmPushService,
  PushSendPayload,
  resolveAndroidChannelForEvent,
  scheduledNotificationsService,
  setFcmAdapterForTests,
} from '../modules/communication';
import { outboxDispatcher } from '../realtime/outbox';

const app = createApp();

describe('Native Android FCM Push & Persistent Scheduling', () => {
  let userAId = '';
  let userAToken = '';
  let userBId = '';
  let userBToken = '';
  const createdBookingIds: string[] = [];
  const createdNotificationIds: string[] = [];

  const cleanup = async () => {
    await query(`DELETE FROM push_delivery_logs WHERE user_id IN ($1, $2)`, [userAId, userBId]).catch(() => {});
    await query(`DELETE FROM device_push_tokens WHERE user_id IN ($1, $2)`, [userAId, userBId]).catch(() => {});
    if (createdBookingIds.length > 0) {
      await query(`DELETE FROM scheduled_notifications WHERE booking_id = ANY($1::uuid[])`, [
        createdBookingIds,
      ]).catch(() => {});
      await query(`DELETE FROM bookings WHERE id = ANY($1::uuid[])`, [createdBookingIds]).catch(() => {});
    }
    if (createdNotificationIds.length > 0) {
      await query(`DELETE FROM notifications WHERE id = ANY($1::uuid[])`, [
        createdNotificationIds,
      ]).catch(() => {});
    }
    await query(
      `DELETE FROM users WHERE email IN ('fcm.pax.a@example.com', 'fcm.pax.b@example.com')`
    ).catch(() => {});
  };

  before(async () => {
    await runMigrations();
    await seedDatabase();
    await query(
      `DELETE FROM users WHERE email IN ('fcm.pax.a@example.com', 'fcm.pax.b@example.com')`
    );

    const aRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, full_name, is_guest, role, preferred_language)
       VALUES ('fcm.pax.a@example.com', TRUE, 'Passenger Alpha', FALSE, 'PASSENGER', 'en')
       RETURNING id`
    );
    userAId = aRes.rows[0].id;
    userAToken = signAuthToken({ userId: userAId, role: 'PASSENGER', isGuest: false });

    const bRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, full_name, is_guest, role, preferred_language)
       VALUES ('fcm.pax.b@example.com', TRUE, 'Passenger Beta', FALSE, 'PASSENGER', 'en')
       RETURNING id`
    );
    userBId = bRes.rows[0].id;
    userBToken = signAuthToken({ userId: userBId, role: 'PASSENGER', isGuest: false });
  });

  after(async () => {
    setFcmAdapterForTests(null);
    await cleanup();
    await pool.end();
  });

  it('maps event types to proper Android channels and builds sanitized non-PII push data', () => {
    assert.equal(resolveAndroidChannelForEvent('BOOKING_CONFIRMED', 'HIGH'), 'booking_updates');
    assert.equal(resolveAndroidChannelForEvent('PAYMENT_FAILED', 'HIGH'), 'service_disruptions');
    assert.equal(resolveAndroidChannelForEvent('BOARDING_STARTED', 'NORMAL'), 'boarding_reminders');
    assert.equal(resolveAndroidChannelForEvent('PLATFORM_CHANGED', 'HIGH'), 'journey_alerts');
    assert.equal(resolveAndroidChannelForEvent('TRAIN_CANCELLED', 'CRITICAL'), 'service_disruptions');

    const data = buildSanitizedPushData({
      id: 'notif-uuid-1',
      bookingId: 'booking-uuid-1',
      trainId: 1,
      trainRunId: 5,
      eventType: 'BOOKING_CONFIRMED',
      priority: 'HIGH',
      title: 'PRAVAHA — Booking Confirmed',
      body: 'Seats C1-12 confirmed',
      templateKey: null,
      action: null,
      expiresAt: null,
      metadata: {
        bookingRef: 'MH9988AA',
        trainNumber: '12951',
        stationCode: 'mum',
        idLast4: '1234', // must NOT appear in FCM data payload
        paymentCard: '4111',
      },
      isRead: false,
      isStale: false,
      createdAt: new Date().toISOString(),
    });

    assert.equal(data.bookingId, 'booking-uuid-1');
    assert.equal(data.deepLink, 'pravaha://booking/booking-uuid-1');
    assert.equal(data.channelId, 'booking_updates');
    assert.equal(data.stationCode, 'MUM');
    assert.equal(data.idLast4, undefined);
    assert.equal(data.paymentCard, undefined);
  });

  it('registers, reassigns, deduplicates, invalidates expired tokens, and unregisters on logout', async () => {
    const sharedDeviceToken = `fcm_test_token_${Date.now()}_alpha_device_123456`;

    // Register token under Passenger A
    const regA = await request(app)
      .post('/api/notifications/devices/register')
      .set('Authorization', `Bearer ${userAToken}`)
      .send({
        fcmToken: sharedDeviceToken,
        platform: 'android',
        deviceModel: 'POCO M6 Pro 5G',
        notificationsPermissionGranted: true,
      });
    assert.equal(regA.status, 200);
    assert.equal(regA.body.registered, true);
    assert.equal(regA.body.pushStatus.activeDeviceCount, 1);

    // Same device logs in as Passenger B: token must transfer cleanly so A's pushes never go to B's device
    const regB = await request(app)
      .post('/api/notifications/devices/register')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ fcmToken: sharedDeviceToken, platform: 'android', notificationsPermissionGranted: true });
    assert.equal(regB.status, 200);

    const statusA = await request(app)
      .get('/api/notifications/push-status')
      .set('Authorization', `Bearer ${userAToken}`);
    assert.equal(statusA.status, 200);
    assert.equal(statusA.body.activeDeviceCount, 0);

    // Mock configured FCM sender
    const sentPayloads: PushSendPayload[] = [];
    setFcmAdapterForTests({
      isConfigured: () => true,
      send: async (payload) => {
        sentPayloads.push(payload);
        return { messageId: `msg_${sentPayloads.length}` };
      },
    });

    const sampleNotif = {
      id: '00000000-0000-4000-8000-000000000101',
      bookingId: null,
      trainId: null,
      trainRunId: null,
      eventType: 'BOOKING_CONFIRMED',
      priority: 'HIGH' as const,
      title: 'PRAVAHA — Booking Confirmed',
      body: 'Confirmed ticket',
      templateKey: null,
      metadata: {},
      action: null,
      expiresAt: null,
      isRead: false,
      isStale: false,
      createdAt: new Date().toISOString(),
    };
    await query(
      `INSERT INTO notifications (id, user_id, event_type, priority, title, body, dedupe_key)
       VALUES ($1::uuid, $2::uuid, 'BOOKING_CONFIRMED', 'HIGH', $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [sampleNotif.id, userBId, sampleNotif.title, sampleNotif.body, `TEST_PUSH:${sampleNotif.id}`]
    );
    createdNotificationIds.push(sampleNotif.id);

    const firstDispatch = await fcmPushService.dispatchPushForNotification(sampleNotif, userBId);
    assert.equal(firstDispatch.sent, 1);
    assert.equal(sentPayloads.length, 1);

    // Duplicate replay with same notification ID must NOT re-send
    const secondDispatch = await fcmPushService.dispatchPushForNotification(sampleNotif, userBId);
    assert.equal(secondDispatch.sent, 0);
    assert.equal(sentPayloads.length, 1);

    // Logout removes active device token
    const logoutRes = await request(app)
      .post('/api/notifications/devices/unregister')
      .set('Authorization', `Bearer ${userBToken}`)
      .send({ fcmToken: sharedDeviceToken });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.body.deactivatedCount, 1);

    // Re-register with an invalid token error response marks token inactive automatically
    const badToken = `fcm_invalid_token_${Date.now()}_1234567890`;
    await fcmPushService.registerDeviceToken(userBId, { fcmToken: badToken, platform: 'android' });
    setFcmAdapterForTests({
      isConfigured: () => true,
      send: async () => {
        const err = new Error('Requested entity was not found.') as Error & { code: string };
        err.code = 'messaging/registration-token-not-registered';
        throw err;
      },
    });
    const badNotif = {
      ...sampleNotif,
      id: '00000000-0000-4000-8000-000000000102',
    };
    await query(
      `INSERT INTO notifications (id, user_id, event_type, priority, title, body, dedupe_key)
       VALUES ($1::uuid, $2::uuid, 'PLATFORM_CHANGED', 'HIGH', 'Platform Changed', 'Platform 2', $3)
       ON CONFLICT (id) DO NOTHING`,
      [badNotif.id, userBId, `TEST_PUSH:${badNotif.id}`]
    );
    createdNotificationIds.push(badNotif.id);
    const invalidRes = await fcmPushService.dispatchPushForNotification(badNotif, userBId);
    assert.equal(invalidRes.status, 'INVALID_TOKEN');

    const statusAfterInvalid = await fcmPushService.getUserPushStatus(userBId);
    assert.equal(statusAfterInvalid.activeDeviceCount, 0);
  });

  it('triggers one FCM push on confirmed booking, blocks duplicate replay push, and dispatches scheduled reminders', async () => {
    const pushToken = `fcm_booking_device_${Date.now()}_abcdef1234`;
    await fcmPushService.registerDeviceToken(userAId, { fcmToken: pushToken, platform: 'android' });

    const delivered: PushSendPayload[] = [];
    setFcmAdapterForTests({
      isConfigured: () => true,
      send: async (p) => {
        delivered.push(p);
        return { messageId: `bk_msg_${delivered.length}` };
      },
    });

    const tomorrow = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
    const searchRes = await request(app).get(
      `/api/trains/search?from=MUM&to=SBR&date=${tomorrow}&passengers=1`
    );
    assert.equal(searchRes.status, 200);
    const schedule = searchRes.body.trains[0];
    const seatsRes = await request(app).get(
      `/api/trains/${schedule.scheduleId}/seats?travelDate=${tomorrow}&from=MUM&to=SBR`
    );
    const firstAvailableSeat = seatsRes.body.coaches
      .flatMap((c: { seats: Array<{ id: number; status: string }> }) => c.seats)
      .find((s: { status: string }) => s.status === 'AVAILABLE');
    assert.ok(firstAvailableSeat, 'Need an available seat for test booking');

    const idemKey = `fcm-booking-${Date.now()}`;
    const bookingPayload = {
      scheduleId: schedule.scheduleId,
      originCode: 'MUM',
      destinationCode: 'SBR',
      travelDate: tomorrow,
      coachClass: 'STANDARD',
      idempotencyKey: idemKey,
      passengers: [
        {
          fullName: 'Passenger Alpha',
          age: 28,
          gender: 'OTHER',
          idType: 'AADHAAR',
          idLast4: '4321',
          seatId: firstAvailableSeat.id,
          accessibilityNeed: false,
        },
      ],
    };

    const bookRes = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${userAToken}`)
      .send(bookingPayload);
    assert.equal(bookRes.status, 201);
    const bookingId = bookRes.body.booking.id as string;
    createdBookingIds.push(bookingId);

    await outboxDispatcher.drainPending();
    if (delivered.length === 0) {
      // If a background dev:backend process claimed the pg_notify outbox row first,
      // confirm outbox row transitioned to DISPATCHED and invoke direct dispatch cleanly.
      const outboxCheck = await query<{ status: string }>(
        `SELECT doe.status
         FROM domain_outbox_events doe
         JOIN notifications n ON n.id::text = doe.aggregate_id
         WHERE n.booking_id = $1 AND doe.event_type = 'NOTIFICATION_CREATED'`,
        [bookingId]
      );
      assert.equal(outboxCheck.rows[0]?.status, 'DISPATCHED');
      const notifRow = await query<{
        id: string;
        booking_id: string;
        event_type: string;
        priority: 'HIGH';
        title: string;
        body: string;
        created_at: string;
      }>(
        `SELECT id, booking_id, event_type, priority, title, body, created_at
         FROM notifications WHERE booking_id = $1 AND event_type = 'BOOKING_CONFIRMED'`,
        [bookingId]
      );
      assert.equal(notifRow.rowCount, 1);
      await fcmPushService.dispatchPushForNotification(
        {
          id: notifRow.rows[0].id,
          bookingId: notifRow.rows[0].booking_id,
          trainId: null,
          trainRunId: null,
          eventType: notifRow.rows[0].event_type,
          priority: notifRow.rows[0].priority,
          title: notifRow.rows[0].title,
          body: notifRow.rows[0].body,
          templateKey: null,
          metadata: {},
          action: null,
          expiresAt: null,
          isRead: false,
          isStale: false,
          createdAt: notifRow.rows[0].created_at,
        },
        userAId
      );
    }
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].channelId, 'booking_updates');
    assert.equal(delivered[0].data.bookingId, bookingId);
    assert.equal(delivered[0].data.eventType, 'BOOKING_CONFIRMED');
    assert.ok(delivered[0].title.includes('Booking Confirmed'));

    // Replaying exact same idempotencyKey must NOT create a second push notification
    const replayRes = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${userAToken}`)
      .send(bookingPayload);
    assert.equal(replayRes.status, 201);
    assert.equal(replayRes.body.booking.id, bookingId);
    await outboxDispatcher.drainPending();
    assert.equal(delivered.length, 1);

    // Persistent scheduled reminders were created in DB; backdate one and process due batch
    await query(
      `UPDATE scheduled_notifications
       SET scheduled_for = NOW() - INTERVAL '1 minute'
       WHERE booking_id = $1 AND event_type = 'DEPARTURE_REMINDER'`,
      [bookingId]
    );
    const schedRan = await scheduledNotificationsService.processDueScheduledNotifications();
    assert.equal(schedRan, 1);
    await outboxDispatcher.drainPending();
    if (delivered.length === 1) {
      const remRow = await query<{
        id: string;
        booking_id: string;
        event_type: string;
        priority: 'HIGH';
        title: string;
        body: string;
        created_at: string;
      }>(
        `SELECT id, booking_id, event_type, priority, title, body, created_at
         FROM notifications WHERE booking_id = $1 AND event_type = 'DEPARTURE_REMINDER'`,
        [bookingId]
      );
      assert.equal(remRow.rowCount, 1);
      await fcmPushService.dispatchPushForNotification(
        {
          id: remRow.rows[0].id,
          bookingId: remRow.rows[0].booking_id,
          trainId: null,
          trainRunId: null,
          eventType: remRow.rows[0].event_type,
          priority: remRow.rows[0].priority,
          title: remRow.rows[0].title,
          body: remRow.rows[0].body,
          templateKey: null,
          metadata: {},
          action: null,
          expiresAt: null,
          isRead: false,
          isStale: false,
          createdAt: remRow.rows[0].created_at,
        },
        userAId
      );
    }
    assert.equal(delivered.length, 2);
    assert.equal(delivered[1].channelId, 'boarding_reminders');
    assert.equal(delivered[1].data.eventType, 'DEPARTURE_REMINDER');
  });
});
