import http from 'http';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import {
  assertSecureProductionConfig,
  DEFAULT_JWT_SECRET,
  DEFAULT_QR_SIGNING_SECRET,
  resolveDatabaseUrl,
} from '../config/env';
import { runMigrations } from '../db/migrate';
import {
  describeDatabaseTarget,
  pool,
  query,
  resolvePgSslConfig,
} from '../db/pool';
import { seedDatabase } from '../db/seed';
import { emitUserEvent, getSocketServer, initSocketServer } from '../realtime/socketServer';

const app = createApp();
const phase0TravelDate = new Date(
  Date.UTC(2029, 0, 1) + (500 + (Math.floor(Date.now() / 1000) % 150)) * 86400000
)
  .toISOString()
  .slice(0, 10);

/** Connects a raw Engine.IO v4 WebSocket client to test real Socket.IO JWT handshakes & rooms. */
function connectSocketIoRaw(
  port: number,
  authPayload: Record<string, unknown> | null,
  extraQuery = ''
): Promise<{
  ws: WebSocket;
  firstPacket: string;
  messages: string[];
}> {
  return new Promise((resolve, reject) => {
    const qs = extraQuery ? `&${extraQuery}` : '';
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket${qs}`);
    const messages: string[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.close();
        reject(new Error('Timed out waiting for Socket.IO handshake response'));
      }
    }, 5000);

    ws.onmessage = (ev) => {
      const data = String(ev.data);
      messages.push(data);
      // Engine.IO open packet '0{...}' -> send Socket.IO CONNECT packet '40' + auth JSON
      if (data.startsWith('0')) {
        const packet = authPayload ? `40${JSON.stringify(authPayload)}` : '40';
        ws.send(packet);
        return;
      }
      // Engine.IO PING '2' -> reply PONG '3'
      if (data === '2') {
        ws.send('3');
        return;
      }
      // Socket.IO CONNECT_ACK '40{...}' or CONNECT_ERROR '44{...}'
      if (!settled && (data.startsWith('40') || data.startsWith('44'))) {
        settled = true;
        clearTimeout(timer);
        resolve({ ws, firstPacket: data, messages });
      }
    };

    ws.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('WebSocket transport error'));
      }
    };
  });
}

describe('Phase 0 — Security Hardening & API Contract Alignment', () => {
  let server: http.Server;
  let port = 0;
  let opsToken = '';
  let ownerToken = '';
  let otherPassengerToken = '';
  let ownerUserId = '';
  let scheduleId = 0;
  let bookingId = '';
  let qrPayload = '';

  before(async () => {
    await runMigrations();
    await seedDatabase();

    server = http.createServer(app);
    initSocketServer(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    const opsLogin = await request(app).post('/api/auth/login').send({
      email: 'ops.control@mahsr-demo.in',
      password: 'OpsAdmin@2026',
    });
    assert.equal(opsLogin.status, 200);
    opsToken = opsLogin.body.token;

    const ownerGuest = await request(app)
      .post('/api/auth/guest')
      .send({ fullName: 'Phase0 Owner Passenger' });
    assert.equal(ownerGuest.status, 201);
    ownerToken = ownerGuest.body.token;
    ownerUserId = ownerGuest.body.user.id;

    const otherGuest = await request(app)
      .post('/api/auth/guest')
      .send({ fullName: 'Phase0 Other Passenger' });
    assert.equal(otherGuest.status, 201);
    otherPassengerToken = otherGuest.body.token;
    assert.ok(otherGuest.body.user.id);

    // Create a booking for ownerUserId for QR validation & gate scan checks
    const searchRes = await request(app).get(`/api/trains/search?from=MUM&to=SBR&date=${phase0TravelDate}`);
    assert.equal(searchRes.status, 200);
    scheduleId = searchRes.body.trains[0].scheduleId;

    const seatsRes = await request(app).get(`/api/trains/${scheduleId}/seats?date=${phase0TravelDate}`);
    const stdCoach = seatsRes.body.coaches.find((c: { coachCode: string }) => c.coachCode === 'C2');
    const freeSeat = stdCoach.seats.find((s: { status: string }) => s.status === 'AVAILABLE');

    const bookRes = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        scheduleId,
        originCode: 'MUM',
        destinationCode: 'SBR',
        travelDate: phase0TravelDate,
        coachClass: 'STANDARD',
        passengers: [
          {
            fullName: 'Phase0 Owner Passenger',
            age: 31,
            gender: 'MALE',
            idType: 'AADHAAR',
            idLast4: '4321',
            seatId: freeSeat.id,
          },
        ],
      });
    assert.equal(bookRes.status, 201);
    bookingId = bookRes.body.booking.id;
    qrPayload = bookRes.body.booking.ticket.qrPayload;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  it('blocks insecure default or short secrets in production startup check', () => {
    assert.doesNotThrow(() =>
      assertSecureProductionConfig({
        port: 4000,
        nodeEnv: 'development',
        corsOrigin: '*',
        publicWebUrl: '',
        databaseUrl: 'postgres://localhost/db',
        jwtSecret: DEFAULT_JWT_SECRET,
        qrSigningSecret: DEFAULT_QR_SIGNING_SECRET,
        simulatorTickMs: 2000,
        twilioAccountSid: '',
        twilioAuthToken: '',
        twilioFromNumber: '',
        msg91AuthKey: '',
        msg91TemplateId: '',
        firebaseProjectId: 'test',
        firebaseServiceAccountJson: '',
        firebaseServiceAccountPath: '',
      })
    );

    assert.throws(
      () =>
        assertSecureProductionConfig({
          port: 4000,
          nodeEnv: 'production',
          corsOrigin: '*',
          publicWebUrl: '',
          databaseUrl: 'postgres://localhost/db',
          jwtSecret: DEFAULT_JWT_SECRET,
          qrSigningSecret: 'a-very-strong-production-qr-secret-key-32chars',
          simulatorTickMs: 2000,
          twilioAccountSid: '',
          twilioAuthToken: '',
          twilioFromNumber: '',
          msg91AuthKey: '',
          msg91TemplateId: '',
          firebaseProjectId: 'test',
          firebaseServiceAccountJson: '',
          firebaseServiceAccountPath: '',
        }),
      /Production startup blocked/
    );

    assert.throws(
      () =>
        assertSecureProductionConfig({
          port: 4000,
          nodeEnv: 'production',
          corsOrigin: '*',
          publicWebUrl: '',
          databaseUrl: 'postgres://localhost/db',
          jwtSecret: 'too-short',
          qrSigningSecret: DEFAULT_QR_SIGNING_SECRET,
          simulatorTickMs: 2000,
          twilioAccountSid: '',
          twilioAuthToken: '',
          twilioFromNumber: '',
          msg91AuthKey: '',
          msg91TemplateId: '',
          firebaseProjectId: 'test',
          firebaseServiceAccountJson: '',
          firebaseServiceAccountPath: '',
        }),
      /Production startup blocked/
    );

    assert.doesNotThrow(() =>
      assertSecureProductionConfig({
        port: 4000,
        nodeEnv: 'production',
        corsOrigin: '*',
        publicWebUrl: '',
        databaseUrl: 'postgres://localhost/db',
        jwtSecret: 'strong-prod-jwt-signing-secret-at-least-32-chars',
        qrSigningSecret: 'strong-prod-qr-hmac-secret-at-least-32-chars',
        simulatorTickMs: 2000,
        twilioAccountSid: '',
        twilioAuthToken: '',
        twilioFromNumber: '',
        msg91AuthKey: '',
        msg91TemplateId: '',
        firebaseProjectId: 'test',
        firebaseServiceAccountJson: '',
        firebaseServiceAccountPath: '',
      })
    );
  });

  it('rejects missing/unresolved DATABASE_URL in production and selects Railway-compatible SSL safely', () => {
    assert.equal(resolveDatabaseUrl({ NODE_ENV: 'production' }), '');
    assert.equal(resolveDatabaseUrl({ RAILWAY_ENVIRONMENT: 'production' }), '');
    assert.equal(
      resolveDatabaseUrl({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://u:p@postgres.railway.internal:5432/railway' }),
      'postgresql://u:p@postgres.railway.internal:5432/railway'
    );

    assert.throws(
      () =>
        assertSecureProductionConfig({
          nodeEnv: 'production',
          databaseUrl: '',
          jwtSecret: 'strong-prod-jwt-signing-secret-at-least-32-chars',
          qrSigningSecret: 'strong-prod-qr-hmac-secret-at-least-32-chars',
        }),
      /DATABASE_URL is missing or empty/
    );

    assert.throws(
      () =>
        assertSecureProductionConfig({
          nodeEnv: 'production',
          databaseUrl: '${{Postgres.DATABASE_URL}}',
          jwtSecret: 'strong-prod-jwt-signing-secret-at-least-32-chars',
          qrSigningSecret: 'strong-prod-qr-hmac-secret-at-least-32-chars',
        }),
      /unresolved template placeholder/
    );

    assert.equal(
      resolvePgSslConfig('postgresql://postgres:secret@postgres.railway.internal:5432/railway', { NODE_ENV: 'production' }),
      false
    );
    assert.deepEqual(
      resolvePgSslConfig('postgresql://postgres:secret@monorail.proxy.rlwy.net:12345/railway', { NODE_ENV: 'production' }),
      { rejectUnauthorized: false }
    );
    assert.deepEqual(
      resolvePgSslConfig('postgresql://postgres:secret@db.example.com:5432/app?sslmode=require', { NODE_ENV: 'development' }),
      { rejectUnauthorized: false }
    );

    const sanitized = describeDatabaseTarget('postgresql://postgres:supersecretpass@monorail.proxy.rlwy.net:12345/railway', {
      NODE_ENV: 'production',
    });
    assert.equal(sanitized, 'host=monorail.proxy.rlwy.net port=12345 db=railway ssl=enabled');
    assert.equal(sanitized.includes('supersecretpass'), false);
  });

  it('enforces JWT authentication & server-authorized rooms on Socket.IO', async () => {
    // 1. Missing token rejected
    const noAuth = await connectSocketIoRaw(port, null);
    assert.ok(noAuth.firstPacket.startsWith('44'), `Expected 44 connect_error, got ${noAuth.firstPacket}`);
    assert.ok(noAuth.firstPacket.includes('UNAUTHORIZED'));
    noAuth.ws.close();

    // 2. Forged token rejected
    const badAuth = await connectSocketIoRaw(port, { token: 'forged.invalid.jwt' });
    assert.ok(badAuth.firstPacket.startsWith('44'));
    assert.ok(badAuth.firstPacket.includes('UNAUTHORIZED'));
    badAuth.ws.close();

    // 3. Passenger attempting query spoofing & subscribe:user hijacking is isolated
    const paxSock = await connectSocketIoRaw(
      port,
      { token: otherPassengerToken },
      `role=OPERATIONS_ADMIN&userId=${encodeURIComponent(ownerUserId)}`
    );
    assert.ok(paxSock.firstPacket.startsWith('40'));

    const opsSock = await connectSocketIoRaw(port, { token: opsToken });
    assert.ok(opsSock.firstPacket.startsWith('40'));

    // Passenger attempts legacy subscribe:user exploit
    paxSock.ws.send(`42${JSON.stringify(['subscribe:user', ownerUserId])}`);
    await new Promise((r) => setTimeout(r, 80));

    // Emit private user event to owner & ops event to operations room
    emitUserEvent(ownerUserId, 'BOOKING_UPDATED', { probe: 'owner-private' });
    const io = getSocketServer()!;
    io.to('operations').emit('mahsr:event', {
      eventType: 'OPERATIONAL_ANNOUNCEMENT',
      timestamp: new Date().toISOString(),
      payload: { probe: 'ops-secret' },
    });

    await new Promise((r) => setTimeout(r, 150));

    const paxText = paxSock.messages.join('\n');
    const opsText = opsSock.messages.join('\n');
    assert.equal(paxText.includes('owner-private'), false, 'Passenger must NOT receive other user events');
    assert.equal(paxText.includes('ops-secret'), false, 'Passenger must NOT join operations room');
    assert.equal(opsText.includes('ops-secret'), true, 'Verified OPERATIONS_ADMIN must receive operations broadcasts');

    paxSock.ws.close();
    opsSock.ws.close();
  });

  it('enforces auth, ownership, and read-only semantics on /api/tickets/validate while preserving operator gate scan', async () => {
    // 1. Unauthenticated caller rejected with 401
    const unauth = await request(app).post('/api/tickets/validate').send({ qrPayload });
    assert.equal(unauth.status, 401);

    // 2. Non-owner passenger rejected with 403
    const nonOwner = await request(app)
      .post('/api/tickets/validate')
      .set('Authorization', `Bearer ${otherPassengerToken}`)
      .send({ qrPayload });
    assert.equal(nonOwner.status, 403);
    assert.equal(nonOwner.body.code, 'FORBIDDEN');

    // 3. Owner succeeds read-only and does NOT mutate tickets.validated_at
    const ownerCheck = await request(app)
      .post('/api/tickets/validate')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ qrPayload });
    assert.equal(ownerCheck.status, 200);
    assert.equal(ownerCheck.body.valid, true);
    assert.equal(ownerCheck.body.readOnly, true);

    const beforeScanDb = await query<{ validated_at: Date | null }>(
      'SELECT validated_at FROM tickets WHERE booking_id = $1',
      [bookingId]
    );
    assert.equal(beforeScanDb.rows[0]?.validated_at, null);

    // 4. Subscribe another passenger strictly to the schedule room BEFORE operator gate scan:
    //    verify no bookingId / bookingRef / PASSENGER_BOARDED PII leaks on schedule rooms
    const scheduleWatcher = await connectSocketIoRaw(port, { token: otherPassengerToken });
    const opsWatcher = await connectSocketIoRaw(port, { token: opsToken });
    try {
      scheduleWatcher.ws.send(`42${JSON.stringify(['subscribe:schedule', scheduleId])}`);
      await new Promise((r) => setTimeout(r, 80));

      // Operator gate scan still sets validated_at & boards passenger
      await request(app)
        .post(`/api/operations/simulator/${scheduleId}/reset`)
        .set('Authorization', `Bearer ${opsToken}`);

      const gateRes = await request(app)
        .post('/api/operations/gate/scan')
        .set('Authorization', `Bearer ${opsToken}`)
        .send({
          qrPayload,
          expectedScheduleId: scheduleId,
          autoOpenBoarding: true,
        });
      assert.equal(gateRes.status, 200);
      assert.equal(gateRes.body.valid, true);
      assert.equal(gateRes.body.ticket.journeyState, 'ONBOARD');

      await new Promise((r) => setTimeout(r, 120));
      const watcherText = scheduleWatcher.messages.join('\n');
      const opsWatcherText = opsWatcher.messages.join('\n');
      assert.equal(watcherText.includes(bookingId), false, 'schedule room must NOT leak passenger bookingId');
      assert.equal(
        watcherText.includes(gateRes.body.ticket.bookingRef),
        false,
        'schedule room must NOT leak passenger bookingRef'
      );
      assert.equal(watcherText.includes('PASSENGER_BOARDED'), false, 'schedule room must NOT emit PASSENGER_BOARDED');
      assert.equal(opsWatcherText.includes('PASSENGER_BOARDED'), true, 'operations room must receive PASSENGER_BOARDED');
    } finally {
      scheduleWatcher.ws.close();
      opsWatcher.ws.close();
    }

    const afterScanDb = await query<{ validated_at: Date | null }>(
      'SELECT validated_at FROM tickets WHERE booking_id = $1',
      [bookingId]
    );
    assert.notEqual(afterScanDb.rows[0]?.validated_at, null);

    // Clean reset back to initial schedule state
    await request(app)
      .post(`/api/operations/simulator/${scheduleId}/reset`)
      .set('Authorization', `Bearer ${opsToken}`);
  });

  it('resets phone_verified to FALSE whenever registered phone changes via PATCH /api/auth/preferences', async () => {
    await query(`UPDATE users SET phone = '+919811112222', phone_verified = TRUE WHERE id = $1`, [
      ownerUserId,
    ]);

    // Same phone (equivalent format) keeps phoneVerified = true
    const sameRes = await request(app)
      .patch('/api/auth/preferences')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ phone: '+91 98111-12222' });
    assert.equal(sameRes.status, 200);
    assert.equal(sameRes.body.user.phoneVerified, true);

    // Different phone resets phoneVerified = false
    const changedRes = await request(app)
      .patch('/api/auth/preferences')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ phone: '+919833334444' });
    assert.equal(changedRes.status, 200);
    assert.equal(changedRes.body.user.phone, '+919833334444');
    assert.equal(changedRes.body.user.phoneVerified, false);
  });

  it('validates integer scheduleIds, UUIDs, and simulator bounds with HTTP 400 (no 500 leaks)', async () => {
    const checks = [
      request(app).get('/api/trains/not-an-id'),
      request(app).get('/api/trains/abc/seats'),
      request(app).get('/api/simulator/status/abc'),
      request(app)
        .post('/api/simulator/abc/start')
        .set('Authorization', `Bearer ${opsToken}`)
        .send({ speedMultiplier: 120 }),
      request(app)
        .post('/api/operations/simulator/0/start')
        .set('Authorization', `Bearer ${opsToken}`),
      request(app)
        .post(`/api/operations/simulator/${scheduleId}/start`)
        .set('Authorization', `Bearer ${opsToken}`)
        .send({ speedMultiplier: 9999 }),
      request(app)
        .get('/api/bookings/not-a-uuid')
        .set('Authorization', `Bearer ${ownerToken}`),
      request(app)
        .post('/api/bookings/not-a-uuid/cancel')
        .set('Authorization', `Bearer ${ownerToken}`),
      request(app)
        .get('/api/tickets/booking/not-a-uuid')
        .set('Authorization', `Bearer ${ownerToken}`),
      request(app)
        .patch('/api/notifications/not-a-uuid/read')
        .set('Authorization', `Bearer ${ownerToken}`),
      request(app)
        .get('/api/operations/bookings/not-a-uuid')
        .set('Authorization', `Bearer ${opsToken}`),
      request(app)
        .get('/api/operations/events?scheduleId=abc')
        .set('Authorization', `Bearer ${opsToken}`),
    ];

    const responses = await Promise.all(checks);
    for (const res of responses) {
      assert.equal(res.status, 400, `Expected 400 validation status, got ${res.status}: ${JSON.stringify(res.body)}`);
    }
  });

  it('exposes boardingGate on GET /api/operations/trains and accurate full aggregations on GET /api/operations/analytics', async () => {
    const trainsRes = await request(app)
      .get('/api/operations/trains')
      .set('Authorization', `Bearer ${opsToken}`);
    assert.equal(trainsRes.status, 200);
    assert.ok(trainsRes.body.trains.length >= 8);
    for (const train of trainsRes.body.trains) {
      assert.equal(typeof train.assignedPlatform, 'number');
      assert.equal(typeof train.boardingGate, 'string');
      assert.ok(train.boardingGate.length > 0);
    }

    const analyticsRes = await request(app)
      .get('/api/operations/analytics')
      .set('Authorization', `Bearer ${opsToken}`);
    assert.equal(analyticsRes.status, 200);

    const dbCheck = await query<{ non_cancelled: string; revenue: string }>(
      `SELECT COUNT(*) FILTER (WHERE journey_state != 'CANCELLED') as non_cancelled,
              COALESCE(SUM(total_fare_inr) FILTER (WHERE journey_state != 'CANCELLED'), 0) as revenue
       FROM bookings`
    );
    assert.equal(
      analyticsRes.body.bookingSummary.nonCancelledCount,
      parseInt(dbCheck.rows[0].non_cancelled, 10)
    );
    assert.equal(
      analyticsRes.body.bookingSummary.totalRevenueInr,
      parseInt(dbCheck.rows[0].revenue, 10)
    );
    assert.equal(typeof analyticsRes.body.eventSummary.totalEvents, 'number');
    assert.equal(typeof analyticsRes.body.bookingSummary.byJourneyState, 'object');
  });
});
