import http from 'http';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import { runMigrations } from '../db/migrate';
import { pool, query, withTransaction } from '../db/pool';
import { seedDatabase } from '../db/seed';
import { getRailwayDataProvider } from '../providers/railway';
import { domainEventBus } from '../realtime/domainEventBus';
import { enqueueOutboxEvent, outboxDispatcher } from '../realtime/outbox';
import { initSocketServer } from '../realtime/socketServer';
import { trainSimulator } from '../modules/virtual-railway-engine';

const app = createApp();

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function futureDateOffset(daysFromBase: number): string {
  const base = Date.UTC(2027, 0, 1) + daysFromBase * 86400000;
  return new Date(base).toISOString().slice(0, 10);
}

describe('Phase 2 — Core Railway Infrastructure, Concurrency & Virtual Engine v2', () => {
  const runDaySeed = (Math.floor(Date.now() / 1000) % 250) + 1;
  let opsToken = '';
  let schedule89101Id = 0; // MUM -> THN -> SRT -> VDD -> ADI -> SBR

  before(async () => {
    await runMigrations();
    await seedDatabase();

    const opsLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ops.control@mahsr-demo.in', password: 'OpsAdmin@2026' });
    assert.equal(opsLogin.status, 200);
    opsToken = opsLogin.body.token;

    const search = await request(app)
      .get('/api/trains/search')
      .query({ from: 'MUM', to: 'SBR', date: '2026-12-30', passengers: 1 });
    assert.equal(search.status, 200);
    const rapid = search.body.trains.find((t: { trainNumber: string }) => t.trainNumber === '89101');
    schedule89101Id = rapid?.scheduleId ?? search.body.trains[0].scheduleId;
  });

  after(async () => {
    await outboxDispatcher.stop();
    await pool.end();
  });

  it('2B Stress: enforces single winner across 12 simultaneous seat booking requests with real timings', async () => {
    const travelDate = futureDateOffset(runDaySeed);
    const passengersCount = 12;
    const paxTokens: string[] = [];

    for (let i = 0; i < passengersCount; i++) {
      const g = await request(app).post('/api/auth/guest').send({ fullName: `Stress Pax ${i + 1}` });
      assert.equal(g.status, 201);
      paxTokens.push(g.body.token);
    }

    const seatsRes = await request(app)
      .get(`/api/trains/${schedule89101Id}/seats`)
      .query({ date: travelDate, from: 'MUM', to: 'SBR' })
      .set('Authorization', `Bearer ${paxTokens[0]}`);
    assert.equal(seatsRes.status, 200);
    const stdCoach = seatsRes.body.coaches.find((c: { coachClass: string }) => c.coachClass === 'STANDARD');
    const targetSeat = stdCoach.seats.find((s: { status: string }) => s.status === 'AVAILABLE');
    assert.ok(targetSeat, 'Expected an available target seat for concurrency stress test');

    const startWall = performance.now();
    const outcomes = await Promise.all(
      paxTokens.map(async (tok, idx) => {
        const reqStart = performance.now();
        const res = await request(app)
          .post('/api/bookings')
          .set('Authorization', `Bearer ${tok}`)
          .send({
            scheduleId: schedule89101Id,
            originCode: 'MUM',
            destinationCode: 'SBR',
            travelDate,
            coachClass: 'STANDARD',
            passengers: [
              {
                fullName: `Race Contender ${idx + 1}`,
                age: 27,
                gender: 'MALE',
                idType: 'AADHAAR',
                idLast4: '1122',
                seatId: targetSeat.id,
              },
            ],
          });
        return {
          status: res.status,
          durationMs: Number((performance.now() - reqStart).toFixed(2)),
        };
      })
    );
    const wallMs = Number((performance.now() - startWall).toFixed(2));

    const successes = outcomes.filter((o) => o.status === 201);
    const conflicts = outcomes.filter((o) => o.status === 409);
    const serverErrors = outcomes.filter((o) => o.status >= 500);
    const durations = outcomes.map((o) => o.durationMs).sort((a, b) => a - b);

    console.log(
      `[Phase2 Benchmark] 12-way seat race: winners=${successes.length}, 409_conflicts=${conflicts.length}, 5xx=${serverErrors.length}, wall_ms=${wallMs}, min_ms=${durations[0]}, avg_ms=${Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(2))}, p95_ms=${percentile(durations, 95)}, max_ms=${durations[durations.length - 1]}`
    );

    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, passengersCount - 1);
    assert.equal(serverErrors.length, 0);

    // Simultaneous lock contention test (12 concurrent /lock-seats on a fresh seat -> strictly 1 winner)
    const seat2 = stdCoach.seats.filter((s: { status: string }) => s.status === 'AVAILABLE')[1];
    assert.ok(seat2);
    const lockRace = await Promise.all(
      paxTokens.map((tok) =>
        request(app)
          .post('/api/bookings/lock-seats')
          .set('Authorization', `Bearer ${tok}`)
          .send({
            scheduleId: schedule89101Id,
            travelDate,
            seatIds: [seat2.id],
            originCode: 'MUM',
            destinationCode: 'SBR',
          })
      )
    );
    assert.equal(lockRace.filter((r) => r.status === 200).length, 1);
    assert.equal(lockRace.filter((r) => r.status === 409).length, passengersCount - 1);
  });

  it('2B Segments & Idempotency: shares non-overlapping segments, rejects overlaps, expires locks & releases on cancel', async () => {
    const travelDate = futureDateOffset(runDaySeed + 300);
    const [paxA, paxB, paxC] = await Promise.all([
      request(app).post('/api/auth/guest').send({ fullName: 'Leg A' }),
      request(app).post('/api/auth/guest').send({ fullName: 'Leg B' }),
      request(app).post('/api/auth/guest').send({ fullName: 'Leg C' }),
    ]);

    const seatsRes = await request(app)
      .get(`/api/trains/${schedule89101Id}/seats`)
      .query({ date: travelDate, from: 'MUM', to: 'SBR' })
      .set('Authorization', `Bearer ${paxA.body.token}`);
    const stdCoach = seatsRes.body.coaches.find((c: { coachClass: string }) => c.coachClass === 'STANDARD');
    const sharedSeat = stdCoach.seats.find((s: { status: string }) => s.status === 'AVAILABLE');
    assert.ok(sharedSeat);

    // 1. Pax A books MUM -> SRT (segments 1..2 on 89101) with explicit idempotencyKey
    const bookA = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxA.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'SRT',
        travelDate,
        coachClass: 'STANDARD',
        idempotencyKey: 'idem-leg-a-001',
        passengers: [{ fullName: 'Leg A', age: 25, gender: 'FEMALE', seatId: sharedSeat.id }],
      });
    assert.equal(bookA.status, 201);

    // 2. Retry with identical idempotencyKey returns the exact same booking without 409
    const bookAReplay = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxA.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'SRT',
        travelDate,
        coachClass: 'STANDARD',
        idempotencyKey: 'idem-leg-a-001',
        passengers: [{ fullName: 'Leg A', age: 25, gender: 'FEMALE', seatId: sharedSeat.id }],
      });
    assert.equal(bookAReplay.status, 201);
    assert.equal(bookAReplay.body.booking.id, bookA.body.booking.id);

    // 2b. Reusing the same idempotencyKey with a modified payload MUST reject with 409 conflict
    const bookAMismatch = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxA.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'VDD',
        travelDate,
        coachClass: 'STANDARD',
        idempotencyKey: 'idem-leg-a-001',
        passengers: [{ fullName: 'Leg A', age: 25, gender: 'FEMALE', seatId: sharedSeat.id }],
      });
    assert.equal(bookAMismatch.status, 409);
    assert.equal(bookAMismatch.body.code, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');

    // 3. Seat availability query for non-overlapping leg SRT -> SBR shows sharedSeat AVAILABLE
    const srtSbrMap = await request(app)
      .get(`/api/trains/${schedule89101Id}/seats`)
      .query({ date: travelDate, from: 'SRT', to: 'SBR' })
      .set('Authorization', `Bearer ${paxB.body.token}`);
    const srtSeat = srtSbrMap.body.coaches
      .flatMap((c: { seats: Array<{ id: number; status: string }> }) => c.seats)
      .find((s: { id: number }) => s.id === sharedSeat.id);
    assert.equal(srtSeat.status, 'AVAILABLE');

    // 4. Pax B locks & books SRT -> SBR on the EXACT same seat
    const lockB = await request(app)
      .post('/api/bookings/lock-seats')
      .set('Authorization', `Bearer ${paxB.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        travelDate,
        seatIds: [sharedSeat.id],
        originCode: 'SRT',
        destinationCode: 'SBR',
      });
    assert.equal(lockB.status, 200);

    const bookB = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxB.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'SRT',
        destinationCode: 'SBR',
        travelDate,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Leg B', age: 29, gender: 'MALE', seatId: sharedSeat.id }],
      });
    assert.equal(bookB.status, 201);

    // 5. Pax C attempting overlapping THN -> VDD is rejected with 409
    const overlapAttempt = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxC.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'THN',
        destinationCode: 'VDD',
        travelDate,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Leg C', age: 30, gender: 'OTHER', seatId: sharedSeat.id }],
      });
    assert.equal(overlapAttempt.status, 409);

    // 6. Concurrent lock expiration + simultaneous booking confirmation (10-way contention when stale lock expires)
    const seat3 = stdCoach.seats.filter((s: { status: string }) => s.status === 'AVAILABLE')[1];
    const lockC = await request(app)
      .post('/api/bookings/lock-seats')
      .set('Authorization', `Bearer ${paxA.body.token}`)
      .send({ scheduleId: schedule89101Id, travelDate, seatIds: [seat3.id], originCode: 'MUM', destinationCode: 'SBR' });
    assert.equal(lockC.status, 200);

    await query(
      `UPDATE seat_locks SET expires_at = NOW() - INTERVAL '10 minutes' WHERE train_run_id = $1 AND seat_id = $2`,
      [lockC.body.trainRunId, seat3.id]
    );
    await query(
      `UPDATE seat_lock_segments SET expires_at = NOW() - INTERVAL '10 minutes' WHERE train_run_id = $1 AND seat_id = $2`,
      [lockC.body.trainRunId, seat3.id]
    );

    const expiryRace = await Promise.all(
      [paxA.body.token, paxB.body.token, paxC.body.token].map((tok, i) =>
        request(app)
          .post('/api/bookings')
          .set('Authorization', `Bearer ${tok}`)
          .send({
            scheduleId: schedule89101Id,
            originCode: 'MUM',
            destinationCode: 'SBR',
            travelDate,
            coachClass: 'STANDARD',
            passengers: [{ fullName: `Expiry Contender ${i}`, age: 31, gender: 'MALE', seatId: seat3.id }],
          })
      )
    );
    assert.equal(expiryRace.filter((r) => r.status === 201).length, 1);
    assert.equal(expiryRace.filter((r) => r.status === 409).length, 2);

    // 7. Cancelling Pax B's SRT -> SBR booking releases segments immediately so Pax C can re-book SRT -> SBR
    const cancelB = await request(app)
      .post(`/api/bookings/${bookB.body.booking.id}/cancel`)
      .set('Authorization', `Bearer ${paxB.body.token}`);
    assert.equal(cancelB.status, 200);
    assert.equal(cancelB.body.booking.journeyState, 'CANCELLED');

    const rebookFreed = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxC.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'SRT',
        destinationCode: 'SBR',
        travelDate,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Rebooked Freed Leg', age: 24, gender: 'FEMALE', seatId: sharedSeat.id }],
      });
    assert.equal(rebookFreed.status, 201);
  });

  it('2C Outbox: rolls back cleanly with zero leaked events, retries failures & deduplicates consumers', async () => {
    const aggId = `rollback-check-${Date.now()}`;
    await assert.rejects(
      () =>
        withTransaction(async (client) => {
          await enqueueOutboxEvent(client, {
            aggregateType: 'TEST',
            aggregateId: aggId,
            eventType: 'TEST_ROLLBACK_EVENT',
            targetRooms: ['operations'],
            payload: { marker: aggId },
          });
          throw new Error('Forced rollback check');
        }),
      /Forced rollback check/
    );

    const leaked = await query(
      `SELECT id FROM domain_outbox_events WHERE aggregate_id = $1`,
      [aggId]
    );
    assert.equal(leaked.rowCount, 0, 'Rolled-back outbox events must not persist');

    // Dispatcher failure -> FAILED + retry -> DISPATCHED, plus duplicate-delivery idempotent guard
    let failOnFirstCall = true;
    let sideEffectExecutions = 0;
    const unsub = domainEventBus.registerConsumer('test-retry-consumer', ['TEST_RETRY_EVENT'], async () => {
      if (failOnFirstCall) {
        failOnFirstCall = false;
        throw new Error('Simulated consumer outage');
      }
      sideEffectExecutions += 1;
    });

    outboxDispatcher.setAutoFlushEnabled(false);
    let insertedEventId = '';
    let insertedOutboxId = 0;

    try {
      await withTransaction(async (client) => {
        const res = await enqueueOutboxEvent(client, {
          aggregateType: 'TEST',
          aggregateId: `retry-${Date.now()}`,
          eventType: 'TEST_RETRY_EVENT',
          targetRooms: ['operations'],
          payload: { step: 1 },
        });
        insertedEventId = res.eventId;
        insertedOutboxId = res.id;
      });

      // Attempt 1 fails -> marked FAILED with attempts = 1
      await outboxDispatcher.dispatchBatch(50, true);
      const afterFail = await query<{ status: string; attempts: number; last_error: string }>(
        `SELECT status, attempts, last_error FROM domain_outbox_events WHERE id = $1`,
        [insertedOutboxId]
      );
      assert.equal(afterFail.rows[0].status, 'FAILED');
      assert.equal(afterFail.rows[0].attempts, 1);
      assert.match(afterFail.rows[0].last_error, /Simulated consumer outage/);
      assert.equal(sideEffectExecutions, 0);

      // Attempt 2 recovers -> marked DISPATCHED and side effect executed ONCE
      await outboxDispatcher.dispatchBatch(50, true);
      const afterRecover = await query<{ status: string }>(
        `SELECT status FROM domain_outbox_events WHERE id = $1`,
        [insertedOutboxId]
      );
      assert.equal(afterRecover.rows[0].status, 'DISPATCHED');
      assert.equal(sideEffectExecutions, 1);

      // Simulate duplicate delivery of same event_id -> processed_domain_events blocks repeat side effect
      await withTransaction(async (client) => {
        await domainEventBus.dispatchToConsumersIdempotently(
          {
            eventId: insertedEventId,
            eventSeq: insertedOutboxId,
            aggregateType: 'TEST',
            aggregateId: 'dup',
            eventType: 'TEST_RETRY_EVENT',
            targetRooms: ['operations'],
            payload: {},
            createdAt: new Date().toISOString(),
          },
          client
        );
      });
      assert.equal(sideEffectExecutions, 1, 'Duplicate delivery must not execute consumer twice');

      // Out-of-sequence dispatch & replay cursor test:
      // Enqueue E1 (fails first attempt) and E2 (dispatches first -> dispatch_seq = S2),
      // then retry E1 so it dispatches later with dispatch_seq > S2.
      // Polling afterSeq=S2 MUST still return E1.
      let failFirstAggregate = true;
      const unsubOrder = domainEventBus.registerConsumer('test-order-consumer', ['BOOKING_UPDATED'], async (evt) => {
        if (evt.aggregateId === 'out-of-order-first' && failFirstAggregate) {
          failFirstAggregate = false;
          throw new Error('Transient failure for E1');
        }
      });

      try {
        let e1EventId = '';
        let e2OutboxId = 0;
        await withTransaction(async (client) => {
          const r1 = await enqueueOutboxEvent(client, {
            aggregateType: 'TEST_ORDER',
            aggregateId: 'out-of-order-first',
            eventType: 'BOOKING_UPDATED',
            targetRooms: ['operations'],
            payload: { marker: 'e1-delayed' },
          });
          e1EventId = r1.eventId;

          const r2 = await enqueueOutboxEvent(client, {
            aggregateType: 'TEST_ORDER',
            aggregateId: 'out-of-order-second',
            eventType: 'BOOKING_UPDATED',
            targetRooms: ['operations'],
            payload: { marker: 'e2-immediate' },
          });
          e2OutboxId = r2.id;
        });

        // Batch 1: E1 fails, E2 dispatches with dispatch_seq S2
        await outboxDispatcher.dispatchBatch(50, true);
        const s2Row = await query<{ dispatch_seq: string }>(
          `SELECT dispatch_seq FROM domain_outbox_events WHERE id = $1`,
          [e2OutboxId]
        );
        const s2Cursor = Number(s2Row.rows[0].dispatch_seq);
        assert.ok(s2Cursor > 0);

        // Batch 2: E1 retries and dispatches with dispatch_seq > S2
        await outboxDispatcher.dispatchBatch(50, true);
        const missedAfterS2 = await request(app)
          .get('/api/realtime/events')
          .query({ afterSeq: s2Cursor })
          .set('Authorization', `Bearer ${opsToken}`);
        assert.equal(missedAfterS2.status, 200);
        assert.ok(
          missedAfterS2.body.events.some(
            (e: { eventId: string; payload: { marker?: string } }) =>
              e.eventId === e1EventId && e.payload?.marker === 'e1-delayed'
          ),
          'Out-of-sequence retry E1 must be visible when polling afterSeq=S2'
        );
      } finally {
        unsubOrder();
      }
    } finally {
      outboxDispatcher.setAutoFlushEnabled(true);
      unsub();
      await outboxDispatcher.drainPending();
    }
  });

  it('2D Virtual Engine v2: isolates dates & sandbox resets, runs multi-train centralized clock, intermediate stops & destination alerts', async () => {
    const provider = getRailwayDataProvider('VIRTUAL_ENGINE');
    assert.equal(provider.sourceId, 'VIRTUAL_ENGINE');
    const stubProvider = getRailwayDataProvider('EXTERNAL_FEED');
    assert.equal(stubProvider.sourceId, 'EXTERNAL_FEED');
    await assert.rejects(() => stubProvider.listRunsForDate('2026-12-25'), /not configured/i);

    // 1. Multi-date isolation (two independent future travel dates)
    const dateA = futureDateOffset(runDaySeed + 600);
    const dateB = futureDateOffset(runDaySeed + 601);

    const [paxSrt, paxSbr, paxNextDay] = await Promise.all([
      request(app).post('/api/auth/guest').send({ fullName: 'Surat Boarding Pax' }),
      request(app).post('/api/auth/guest').send({ fullName: 'Sabarmati Pax' }),
      request(app).post('/api/auth/guest').send({ fullName: 'Next Day Pax' }),
    ]);

    const seatsA = await request(app)
      .get(`/api/trains/${schedule89101Id}/seats`)
      .query({ date: dateA, from: 'MUM', to: 'SBR' })
      .set('Authorization', `Bearer ${paxSbr.body.token}`);
    const availA = seatsA.body.coaches
      .find((c: { coachClass: string }) => c.coachClass === 'STANDARD')
      .seats.filter((s: { status: string }) => s.status === 'AVAILABLE');

    const seatsB = await request(app)
      .get(`/api/trains/${schedule89101Id}/seats`)
      .query({ date: dateB, from: 'MUM', to: 'SBR' })
      .set('Authorization', `Bearer ${paxNextDay.body.token}`);
    const availB = seatsB.body.coaches
      .find((c: { coachClass: string }) => c.coachClass === 'STANDARD')
      .seats.filter((s: { status: string }) => s.status === 'AVAILABLE');

    await Promise.all([
      request(app)
        .post(`/api/simulator/${schedule89101Id}/reset`)
        .set('Authorization', `Bearer ${opsToken}`)
        .send({ runDate: dateA, runMode: 'LIVE' }),
      request(app)
        .post(`/api/simulator/${schedule89101Id}/reset`)
        .set('Authorization', `Bearer ${opsToken}`)
        .send({ runDate: dateB, runMode: 'LIVE' }),
    ]);

    // Pax 1: MUM -> SRT on dateA
    const bookMumSrt = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxSrt.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'SRT',
        travelDate: dateA,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Aligths At Surat', age: 28, gender: 'MALE', seatId: availA[0].id }],
      });
    assert.equal(bookMumSrt.status, 201);

    // Pax 2: MUM -> SBR on dateA
    const bookMumSbr = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxSbr.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'SBR',
        travelDate: dateA,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Aligths At SBR', age: 30, gender: 'FEMALE', seatId: availA[1].id }],
      });
    assert.equal(bookMumSbr.status, 201);

    // Pax 3: SRT -> SBR intermediate boarder on dateA sharing availA[0] (non-overlapping with MUM -> SRT)
    const bookSrtSbr = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxSrt.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'SRT',
        destinationCode: 'SBR',
        travelDate: dateA,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Boards At Surat', age: 32, gender: 'OTHER', seatId: availA[0].id }],
      });
    assert.equal(bookSrtSbr.status, 201);

    // Pax 4: MUM -> SBR on dateB
    const bookNextDay = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxNextDay.body.token}`)
      .send({
        scheduleId: schedule89101Id,
        originCode: 'MUM',
        destinationCode: 'SBR',
        travelDate: dateB,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Next Day Traveler', age: 26, gender: 'FEMALE', seatId: availB[0].id }],
      });
    assert.equal(bookNextDay.status, 201);

    // Sandbox reset must NEVER affect dateA LIVE bookings or dateB LIVE bookings
    const sandboxReset = await request(app)
      .post(`/api/simulator/${schedule89101Id}/reset`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ runMode: 'SANDBOX' });
    assert.equal(sandboxReset.status, 200);
    assert.equal(sandboxReset.body.simulation.runMode, 'SANDBOX');

    // Open boarding on dateA run, board both MUM passengers (MUM -> SRT and MUM -> SBR), then depart MUM
    await request(app)
      .post(`/api/simulator/${schedule89101Id}/open-boarding`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ runDate: dateA, runMode: 'LIVE' });

    const scan1 = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        qrPayload: bookMumSrt.body.booking.ticket.qrPayload,
        gateStationCode: 'MUM',
      });
    assert.equal(scan1.status, 200);

    const scan2 = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({
        qrPayload: bookMumSbr.body.booking.ticket.qrPayload,
        gateStationCode: 'MUM',
      });
    assert.equal(scan2.status, 200);

    // Advance +60 min (past MUM departure & THN intermediate stop -> approaching/arriving SRT)
    const runSnapBeforeSrt = await request(app)
      .post(`/api/simulator/${schedule89101Id}/advance`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ deltaSimMinutes: 60, runDate: dateA, runMode: 'LIVE' });
    assert.equal(runSnapBeforeSrt.status, 200);

    // Delay +15m propagation before reaching SBR increases ETA accurately
    const delayedRun = await request(app)
      .post(`/api/simulator/${schedule89101Id}/delay`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ delayMinutes: 15, reason: 'OHE voltage check', runDate: dateA, runMode: 'LIVE' });
    assert.equal(delayedRun.status, 200);
    assert.equal(delayedRun.body.simulation.delayMinutes, 15);

    // Intermediate boarding at Surat (`SRT -> SBR`): station gate MUST approve SRT ticket even AFTER MUM departed!
    // Advance slightly until SRT window opens (MUM->SRT scheduled ~64m + 15m delay = 79m)
    await request(app)
      .post(`/api/simulator/${schedule89101Id}/advance`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ deltaSimMinutes: 12, runDate: dateA, runMode: 'LIVE' });

    // Confirm MUM stop is now CLOSED while SRT passenger can board at gateStationCode: 'SRT'
    const lateMumScan = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ bookingRef: bookSrtSbr.body.booking.bookingRef, gateStationCode: 'MUM' });
    assert.equal(lateMumScan.status, 409);

    const validSrtScan = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ qrPayload: bookSrtSbr.body.booking.ticket.qrPayload, gateStationCode: 'SRT' });
    assert.equal(validSrtScan.status, 200);
    assert.equal(validSrtScan.body.ticket.journeyState, 'ONBOARD');

    // Advance to Surat arrival (+10m -> total 82m > ~79m): MUM->SRT passenger MUST complete while MUM->SBR stays ONBOARD!
    await request(app)
      .post(`/api/simulator/${schedule89101Id}/advance`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ deltaSimMinutes: 10, runDate: dateA, runMode: 'LIVE' });

    const [srtBookingAfter, sbrBookingAfter, dateBAfter] = await Promise.all([
      request(app).get(`/api/bookings/${bookMumSrt.body.booking.id}`).set('Authorization', `Bearer ${paxSrt.body.token}`),
      request(app).get(`/api/bookings/${bookMumSbr.body.booking.id}`).set('Authorization', `Bearer ${paxSbr.body.token}`),
      request(app).get(`/api/bookings/${bookNextDay.body.booking.id}`).set('Authorization', `Bearer ${paxNextDay.body.token}`),
    ]);

    assert.equal(srtBookingAfter.body.booking.journeyState, 'COMPLETED');
    assert.equal(sbrBookingAfter.body.booking.journeyState, 'ONBOARD');
    // Date B (2026-12-26) remained completely untouched!
    assert.equal(dateBAfter.body.booking.journeyState, 'BOOKED');
    assert.equal(dateBAfter.body.booking.simulation.phase, 'SCHEDULED');

    // Centralized Clock check in SANDBOX: advance 06:00 -> 07:15 moves BOTH 89101 (06:15) & 89102 (07:00) together
    const resetClk = await request(app)
      .post('/api/simulator/clock/reset')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ environment: 'SANDBOX', activeRunDate: '2026-12-29', simMinutesSinceMidnight: 360 });
    assert.equal(resetClk.status, 200);

    const advClk = await request(app)
      .post('/api/simulator/clock/advance')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ environment: 'SANDBOX', deltaSimMinutes: 75 });
    assert.equal(advClk.status, 200);
    assert.equal(advClk.body.clock.simMinutesSinceMidnight, 435);
    assert.ok(advClk.body.updatedRuns.length >= 2, 'Centralized clock advance must move multiple active trains');
  });

  it('2C/2E Socket.IO & Replay: delivers events cleanly and prevents unauthorized cross-user event replay', async () => {
    const server = http.createServer(app);
    initSocketServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };

    try {
      const paxRes = await request(app).post('/api/auth/guest').send({ fullName: 'Reconnect Pax' });
      const otherRes = await request(app).post('/api/auth/guest').send({ fullName: 'Other Pax' });
      const paxToken = paxRes.body.token as string;
      const otherToken = otherRes.body.token as string;
      const paxId = paxRes.body.user.id as string;

      // Record baseline sequence before disconnect
      const initialReplay = await request(app)
        .get('/api/realtime/events')
        .query({ afterSeq: 0 })
        .set('Authorization', `Bearer ${paxToken}`);
      assert.equal(initialReplay.status, 200);
      const cursor = initialReplay.body.latestSeq as number;

      // Connect WS client, disconnect intentionally, emit outbox event while disconnected, then replay on reconnect
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/socket.io/?EIO=4&transport=websocket`, {
        headers: { Authorization: `Bearer ${paxToken}` },
      } as never);
      await new Promise<void>((resolve) => ws.addEventListener('open', () => resolve(), { once: true }));
      ws.close();

      await withTransaction(async (client) => {
        await enqueueOutboxEvent(client, {
          aggregateType: 'BOOKING',
          aggregateId: 'reconnect-marker',
          eventType: 'BOOKING_UPDATED',
          targetRooms: [`user:${paxId}`],
          payload: { userId: paxId, marker: 'missed-while-offline' },
        });
        await enqueueOutboxEvent(client, {
          aggregateType: 'OPS',
          aggregateId: 'ops-secret-marker',
          eventType: 'PASSENGER_BOARDED',
          targetRooms: ['operations'],
          payload: { confidential: true },
        });
      });

      const missedReplay = await request(app)
        .get('/api/realtime/events')
        .query({ afterSeq: cursor })
        .set('Authorization', `Bearer ${paxToken}`);
      assert.equal(missedReplay.status, 200);
      assert.ok(
        missedReplay.body.events.some(
          (e: { payload: { marker?: string } }) => e.payload?.marker === 'missed-while-offline'
        )
      );
      // Security: Passenger MUST NOT replay operations-only events
      assert.equal(
        missedReplay.body.events.some(
          (e: { payload: { confidential?: boolean } }) => e.payload?.confidential === true
        ),
        false
      );

      // Security: Unrelated passenger MUST NOT replay Pax's private event
      const crossUserReplay = await request(app)
        .get('/api/realtime/events')
        .query({ afterSeq: cursor })
        .set('Authorization', `Bearer ${otherToken}`);
      assert.equal(crossUserReplay.status, 200);
      assert.equal(
        crossUserReplay.body.events.some(
          (e: { payload: { marker?: string } }) => e.payload?.marker === 'missed-while-offline'
        ),
        false
      );

      // Reconnect WS client and confirm live post-commit outbox delivery to user room
      const ws2 = new WebSocket(`ws://127.0.0.1:${addr.port}/socket.io/?EIO=4&transport=websocket`, {
        headers: { Authorization: `Bearer ${paxToken}` },
      } as never);
      const receivedLive = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for live WS reconnect delivery')), 4000);
        ws2.addEventListener('message', (ev) => {
          const text = String(ev.data);
          if (text.includes('post-reconnect-live')) {
            clearTimeout(timer);
            resolve(text);
          }
        });
      });
      await new Promise<void>((resolve) => ws2.addEventListener('open', () => resolve(), { once: true }));
      const joinedAck = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 600);
        ws2.addEventListener('message', (ev) => {
          if (String(ev.data).startsWith('40')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      // Socket.IO handshake ack
      ws2.send('40');
      await joinedAck;

      await withTransaction(async (client) => {
        await enqueueOutboxEvent(client, {
          aggregateType: 'BOOKING',
          aggregateId: 'reconnect-live-marker',
          eventType: 'BOOKING_UPDATED',
          targetRooms: [`user:${paxId}`],
          payload: { userId: paxId, marker: 'post-reconnect-live' },
        });
      });

      const liveMsg = await receivedLive;
      assert.ok(liveMsg.includes('post-reconnect-live'));
      ws2.close();

      // Verify existing seeded passenger account remains intact and readable after test suite mutations
      const demoPax = await query<{ email: string; role: string }>(
        `SELECT email, role FROM users WHERE email = 'aarav.mehta@mahsr-demo.in'`
      );
      assert.equal(demoPax.rowCount, 1);
      assert.equal(demoPax.rows[0].role, 'PASSENGER');
    } finally {
      server.close();
    }
  });
});
