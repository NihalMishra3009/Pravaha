import http from 'node:http';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import { STATION_BY_CODE } from '../config/stations';
import { runMigrations } from '../db/migrate';
import { pool, query } from '../db/pool';
import { seedDatabase } from '../db/seed';
import { trainSimulator } from '../modules/virtual-railway-engine';
import {
  computeBearingDeg,
  computeRunGeoPosition,
} from '../modules/virtual-railway-engine/geoKinematics';
import { outboxDispatcher } from '../realtime/outbox';

const app = createApp();

describe('Phase 9 — End-to-End Geo Synchronization, Clock Pause, Arrival & QR Onboarding', () => {
  let opsToken = '';
  let paxAToken = '';
  let paxBToken = '';
  let paxAId = '';
  let paxBId = '';
  let nbScheduleId = 1;
  let sbScheduleId = 2;
  let bookingAId = '';
  let bookingBId = '';
  let origLiveClock: {
    activeRunDate: string;
    simMinutesSinceMidnight: number;
    speedMultiplier: number;
  };
  let origSandboxClock: {
    activeRunDate: string;
    simMinutesSinceMidnight: number;
    speedMultiplier: number;
  };

  const testDate = new Date(
    Date.UTC(2033, 2, 1) + ((Math.floor(Date.now() / 1000) % 500) + 15) * 86400000
  )
    .toISOString()
    .slice(0, 10);

  before(async () => {
    await runMigrations();
    await seedDatabase();

    const [liveClk, sbClk] = await Promise.all([
      trainSimulator.getClock('LIVE'),
      trainSimulator.getClock('SANDBOX'),
    ]);
    origLiveClock = liveClk;
    origSandboxClock = sbClk;

    const opsLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ops.control@mahsr-demo.in', password: 'OpsAdmin@2026' });
    assert.equal(opsLogin.status, 200);
    opsToken = opsLogin.body.token;

    const paxALogin = await request(app).post('/api/auth/guest').send({ fullName: 'Geo Pax A' });
    assert.equal(paxALogin.status, 201);
    paxAToken = paxALogin.body.token;
    paxAId = paxALogin.body.user.id;

    const paxBLogin = await request(app).post('/api/auth/guest').send({ fullName: 'Geo Pax B' });
    assert.equal(paxBLogin.status, 201);
    paxBToken = paxBLogin.body.token;
    paxBId = paxBLogin.body.user.id;

    // Identify one Northbound and one Southbound schedule dynamically from catalogue
    const [nbRes, sbRes] = await Promise.all([
      request(app).get(`/api/trains/search?from=MUM&to=SBR&date=${testDate}`),
      request(app).get(`/api/trains/search?from=SBR&to=MUM&date=${testDate}`),
    ]);
    assert.equal(nbRes.status, 200);
    assert.equal(sbRes.status, 200);
    const nb = nbRes.body.trains[0];
    const sb = sbRes.body.trains[0];
    assert.ok(nb, 'Expected at least one NORTHBOUND schedule');
    assert.ok(sb, 'Expected at least one SOUTHBOUND schedule');
    nbScheduleId = nb.scheduleId;
    sbScheduleId = sb.scheduleId;
  });

  after(async () => {
    const ids = [bookingAId, bookingBId].filter(Boolean);
    if (ids.length > 0) {
      await query(
        `UPDATE bookings SET journey_state = 'COMPLETED', updated_at = NOW() WHERE id = ANY($1::uuid[])`,
        [ids]
      );
    }
    await trainSimulator.pauseClock('LIVE');
    await trainSimulator.pauseClock('SANDBOX');
    await trainSimulator.resetClock({
      environment: 'LIVE',
      activeRunDate: origLiveClock.activeRunDate,
      simMinutesSinceMidnight: origLiveClock.simMinutesSinceMidnight,
    });
    await trainSimulator.resetClock({
      environment: 'SANDBOX',
      activeRunDate: origSandboxClock.activeRunDate,
      simMinutesSinceMidnight: origSandboxClock.simMinutesSinceMidnight,
    });
  });

  it('G: computes accurate geographic positions and opposite headings for NB & SB runs', () => {
    const mum = STATION_BY_CODE.get('MUM')!;
    const sbr = STATION_BY_CODE.get('SBR')!;

    const nbStart = computeRunGeoPosition({
      direction: 'NORTHBOUND',
      originCode: 'MUM',
      destinationCode: 'SBR',
      progressRatio: 0,
      currentKm: 0,
      phase: 'BOARDING',
    });
    assert.ok(Math.abs(nbStart.currentLatitude - mum.latitude) < 1e-4);
    assert.ok(Math.abs(nbStart.currentLongitude - mum.longitude) < 1e-4);
    assert.ok(
      nbStart.headingDeg < 90 || nbStart.headingDeg > 270,
      `Expected northward-hemisphere heading from MUM->THN, got ${nbStart.headingDeg}`
    );

    const nbEnd = computeRunGeoPosition({
      direction: 'NORTHBOUND',
      originCode: 'MUM',
      destinationCode: 'SBR',
      progressRatio: 1,
      currentKm: 508.2,
      phase: 'ARRIVED',
    });
    assert.ok(Math.abs(nbEnd.currentLatitude - sbr.latitude) < 1e-4);
    assert.ok(Math.abs(nbEnd.currentLongitude - sbr.longitude) < 1e-4);

    const sbMid = computeRunGeoPosition({
      direction: 'SOUTHBOUND',
      originCode: 'SBR',
      destinationCode: 'MUM',
      progressRatio: 0.5,
      currentKm: 254.1,
      phase: 'EN_ROUTE',
    });
    assert.ok(sbMid.headingDeg > 140 && sbMid.headingDeg < 220, `Expected southward heading, got ${sbMid.headingDeg}`);
    const nbVsSbBearingDiff = Math.abs(
      computeBearingDeg(mum.latitude, mum.longitude, sbr.latitude, sbr.longitude) - sbMid.headingDeg
    );
    assert.ok(nbVsSbBearingDiff > 120);
  });

  it('A, B, C, E: keeps Web fleet & mobile run state identically synced through advance, pause, arrival, and dual directions', async () => {
    // 1. Reset SANDBOX clock to 06:00 and advance 40 minutes
    await request(app)
      .post('/api/operations/simulator/clock/reset')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ environment: 'SANDBOX', activeRunDate: testDate, simMinutesSinceMidnight: 360 });

    const advRes = await request(app)
      .post('/api/operations/simulator/clock/advance')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ environment: 'SANDBOX', deltaSimMinutes: 40 });
    assert.equal(advRes.status, 200);

    // Fetch via Web Ops Fleet endpoint AND Mobile per-run status endpoint
    const opsTrainsRes = await request(app)
      .get(`/api/operations/trains?runMode=SANDBOX&date=${testDate}`)
      .set('Authorization', `Bearer ${opsToken}`);
    assert.equal(opsTrainsRes.status, 200);

    const webNb = opsTrainsRes.body.trains.find(
      (t: { scheduleId: number }) => t.scheduleId === nbScheduleId
    );
    assert.ok(webNb);
    assert.equal(typeof webNb.simulation.currentLatitude, 'number');
    assert.equal(typeof webNb.simulation.currentLongitude, 'number');
    assert.equal(typeof webNb.simulation.headingDeg, 'number');
    assert.equal(typeof webNb.simulation.eventSeq, 'number');

    const mobileNbRes = await request(app)
      .get(
        `/api/simulator/status/${nbScheduleId}?trainRunId=${webNb.trainRunId}&runDate=${testDate}&runMode=SANDBOX`
      );
    assert.equal(mobileNbRes.status, 200);
    const mobileSim = mobileNbRes.body.simulation;

    assert.equal(mobileSim.trainRunId, webNb.trainRunId);
    assert.equal(mobileSim.phase, webNb.simulation.phase);
    assert.equal(mobileSim.currentKm, webNb.simulation.currentKm);
    assert.equal(mobileSim.currentLatitude, webNb.simulation.currentLatitude);
    assert.equal(mobileSim.currentLongitude, webNb.simulation.currentLongitude);
    assert.equal(mobileSim.etaDestinationMin, webNb.simulation.etaDestinationMin);

    // 2. Clock PAUSED: even if tr.is_running was set TRUE on a run, tickAllRunning MUST NOT advance while clock is paused
    await query(`UPDATE train_runs SET is_running = TRUE, updated_at = NOW() - INTERVAL '5 seconds' WHERE id = $1`, [
      webNb.trainRunId,
    ]);
    await (trainSimulator as unknown as { tickAllRunning: () => Promise<void> }).tickAllRunning();

    const afterPausedTickRes = await request(app).get(
      `/api/simulator/status/${nbScheduleId}?trainRunId=${webNb.trainRunId}`
    );
    assert.equal(afterPausedTickRes.status, 200);
    assert.equal(
      afterPausedTickRes.body.simulation.progressRatio,
      webNb.simulation.progressRatio,
      'Paused simulation clock must freeze train progress'
    );
    assert.equal(
      afterPausedTickRes.body.simulation.currentLatitude,
      webNb.simulation.currentLatitude
    );

    // 3. Advance to destination -> ARRIVED at SBR coordinates (not origin MUM)
    const arrivalRes = await request(app)
      .post('/api/operations/simulator/clock/advance')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ environment: 'SANDBOX', deltaSimMinutes: 250 });
    assert.equal(arrivalRes.status, 200);

    const webAfterArrival = await request(app)
      .get(`/api/operations/trains?runMode=SANDBOX&date=${testDate}`)
      .set('Authorization', `Bearer ${opsToken}`);
    const arrivedNb = webAfterArrival.body.trains.find(
      (t: { scheduleId: number }) => t.scheduleId === nbScheduleId
    );
    const movedSb = webAfterArrival.body.trains.find(
      (t: { scheduleId: number }) => t.scheduleId === sbScheduleId
    );
    assert.equal(arrivedNb.simulation.phase, 'ARRIVED');
    assert.equal(arrivedNb.simulation.progressRatio, 1);
    assert.equal(arrivedNb.simulation.currentSpeedKmh, 0);
    assert.equal(arrivedNb.simulation.currentStationCode, 'SBR');
    const sbr = STATION_BY_CODE.get('SBR')!;
    assert.ok(Math.abs(arrivedNb.simulation.currentLatitude - sbr.latitude) < 1e-4);
    assert.ok(Math.abs(arrivedNb.simulation.currentLongitude - sbr.longitude) < 1e-4);
    assert.ok(movedSb.simulation.eventSeq >= arrivedNb.simulation.eventSeq || movedSb.simulation.eventSeq > 0);
  });

  it('D, F: transitions only the QR-verified passenger to ONBOARD and isolates replay events per user', async () => {
    const seatsRes = await request(app)
      .get(`/api/trains/${nbScheduleId}/seats`)
      .query({ date: testDate, from: 'MUM', to: 'SBR' })
      .set('Authorization', `Bearer ${paxAToken}`);
    assert.equal(seatsRes.status, 200);
    const stdCoach = seatsRes.body.coaches.find((c: { coachClass: string }) => c.coachClass === 'STANDARD');
    const freeSeats = stdCoach.seats.filter((s: { status: string }) => s.status === 'AVAILABLE');
    assert.ok(freeSeats.length >= 2);

    const bookARes = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxAToken}`)
      .send({
        scheduleId: nbScheduleId,
        originCode: 'MUM',
        destinationCode: 'SBR',
        travelDate: testDate,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Pax Alpha', age: 30, gender: 'MALE', seatId: freeSeats[0].id }],
      });
    assert.equal(bookARes.status, 201);
    const bookingA = bookARes.body.booking;
    bookingAId = bookingA.id;

    const bookBRes = await request(app)
      .post('/api/bookings')
      .set('Authorization', `Bearer ${paxBToken}`)
      .send({
        scheduleId: nbScheduleId,
        originCode: 'MUM',
        destinationCode: 'SBR',
        travelDate: testDate,
        coachClass: 'STANDARD',
        passengers: [{ fullName: 'Pax Beta', age: 27, gender: 'FEMALE', seatId: freeSeats[1].id }],
      });
    assert.equal(bookBRes.status, 201);
    const bookingB = bookBRes.body.booking;
    bookingBId = bookingB.id;

    // Reset LIVE run cleanly and open boarding
    await request(app)
      .post(`/api/operations/simulator/${nbScheduleId}/reset`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ trainRunId: bookingA.trainRunId });
    await request(app)
      .post(`/api/operations/simulator/${nbScheduleId}/open-boarding`)
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ trainRunId: bookingA.trainRunId });

    // Opening boarding must NOT transition passengers to ONBOARD prematurely
    const preScanA = await request(app)
      .get(`/api/bookings/${bookingA.id}`)
      .set('Authorization', `Bearer ${paxAToken}`);
    assert.notEqual(preScanA.body.booking.journeyState, 'ONBOARD');

    const latestSeqRes = await request(app)
      .get('/api/realtime/events?afterSeq=0&limit=1')
      .set('Authorization', `Bearer ${paxAToken}`);
    const baselineSeq = Number(latestSeqRes.body.latestSeq ?? 0);

    // Operator scans Pax A's QR code
    const scanRes = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ qrPayload: bookingA.ticket.qrPayload, expectedScheduleId: nbScheduleId });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.body.valid, true);
    assert.equal(scanRes.body.code, 'VALID_TICKET');

    // Duplicate scan rejected cleanly
    const dupScan = await request(app)
      .post('/api/operations/gate/scan')
      .set('Authorization', `Bearer ${opsToken}`)
      .send({ qrPayload: bookingA.ticket.qrPayload, expectedScheduleId: nbScheduleId });
    assert.equal(dupScan.status, 409);
    assert.equal(dupScan.body.code, 'ALREADY_BOARDED');

    // Verify Pax A is ONBOARD while Pax B remains untouched
    const [postA, postB] = await Promise.all([
      request(app).get(`/api/bookings/${bookingA.id}`).set('Authorization', `Bearer ${paxAToken}`),
      request(app).get(`/api/bookings/${bookingB.id}`).set('Authorization', `Bearer ${paxBToken}`),
    ]);
    assert.equal(postA.body.booking.journeyState, 'ONBOARD');
    assert.notEqual(postB.body.booking.journeyState, 'ONBOARD');

    await outboxDispatcher.drainPending();

    // Replay check: Pax B must NEVER see Pax A's private PASSENGER_BOARDED payload
    const [replayA, replayB] = await Promise.all([
      request(app)
        .get(`/api/realtime/events?afterSeq=${baselineSeq}`)
        .set('Authorization', `Bearer ${paxAToken}`),
      request(app)
        .get(`/api/realtime/events?afterSeq=${baselineSeq}`)
        .set('Authorization', `Bearer ${paxBToken}`),
    ]);

    const aBoarded = replayA.body.events.filter(
      (e: { eventType: string; payload?: { bookingId?: string } }) =>
        e.eventType === 'PASSENGER_BOARDED' && e.payload?.bookingId === bookingA.id
    );
    const bSawABoarded = replayB.body.events.filter(
      (e: { eventType: string; payload?: { bookingId?: string } }) =>
        e.eventType === 'PASSENGER_BOARDED' && e.payload?.bookingId === bookingA.id
    );
    assert.equal(aBoarded.length, 1);
    assert.equal(bSawABoarded.length, 0);
    assert.equal(typeof aBoarded[0].payload.trainRunId, 'number');
  });
});
