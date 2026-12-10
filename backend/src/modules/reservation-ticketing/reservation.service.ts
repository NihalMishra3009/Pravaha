import crypto from 'crypto';
import {
  CoachClass,
  computeBookingFareBreakdown,
  computeCoachClassFareInr,
  computeDistanceRatio,
  computeSegmentKm,
  CORRIDOR_CONSTANTS,
  JourneyState,
  RailwayRunSnapshot,
  RunMode,
  SimulationStateSnapshot,
  UserRole,
} from '@pravaha/contracts';
import { query, withTransactionRetry } from '../../db/pool';
import { getRailwayDataProvider } from '../../providers/railway';
import { enqueueOutboxEvent } from '../../realtime/outbox';
import { transitionBookingState } from '../journey-lifecycle';
import {
  cancelBookingRemindersInTx,
  createNotification,
  scheduleBookingRemindersInTx,
} from '../communication';
import { ensureTrainRunInTx, formatDateOnly } from '../virtual-railway-engine';
import { createSignedQrTicket, verifySignedQrTicket } from './qrTicket';
import { HydratedBookingRow, reservationRepository } from './reservation.repository';

function createHttpError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function generateBookingRef(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'MH';
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return code;
}

function serializeHydratedBooking(
  r: HydratedBookingRow,
  sim: SimulationStateSnapshot | RailwayRunSnapshot | null
) {
  return {
    id: r.id,
    bookingRef: r.booking_ref,
    userId: r.user_id,
    trainRunId:
      r.train_run_id !== null && r.train_run_id !== undefined
        ? parseInt(String(r.train_run_id), 10)
        : null,
    originStopSequence: r.origin_stop_sequence,
    destinationStopSequence: r.destination_stop_sequence,
    runMode: r.run_mode ?? 'LIVE',
    scheduleId: r.schedule_id,
    trainId: r.train_id,
    trainNumber: r.train_number,
    trainName: r.train_name,
    serviceType: r.service_type,
    direction: r.direction,
    travelDate: formatDateOnly(r.travel_date),
    origin: {
      code: r.origin_code,
      name: r.origin_name,
      city: r.origin_city,
      departureTime: r.departure_time,
    },
    destination: {
      code: r.destination_code,
      name: r.destination_name,
      city: r.destination_city,
      arrivalTime: r.arrival_time,
    },
    durationMinutes: Number(r.to_arr_offset) - Number(r.from_dep_offset),
    coachClass: r.coach_class,
    journeyState: r.journey_state,
    totalFareInr: r.total_fare_inr,
    fareBreakdown: r.fare_breakdown,
    assignedPlatform: r.assigned_platform,
    boardingGate: r.boarding_gate,
    boardingStatus: sim?.boardingStatus ?? r.boarding_status,
    paymentStatus: r.payment_status,
    assistanceRequested: r.assistance_requested,
    assistanceNote: r.assistance_note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    passengers: r.passengers ?? [],
    ticket: r.ticket_id
      ? {
          id: r.ticket_id,
          ticketCode: r.ticket_code,
          qrPayload: r.qr_payload,
          qrSignature: r.qr_signature,
          status: r.ticket_status,
          issuedAt: r.issued_at,
        }
      : null,
    journeyHistory: r.journey_history ?? [],
    simulation: sim,
  };
}

function computeBookingRequestHash(params: {
  scheduleId: number;
  originCode: string;
  destinationCode: string;
  travelDate: string;
  coachClass: CoachClass;
  runMode: RunMode;
  passengers: Array<{
    fullName: string;
    age: number;
    gender: string;
    idType: string;
    idLast4: string;
    seatId: number;
    accessibilityNeed: boolean;
  }>;
}): string {
  const canonical = JSON.stringify({
    scheduleId: params.scheduleId,
    originCode: params.originCode,
    destinationCode: params.destinationCode,
    travelDate: params.travelDate,
    coachClass: params.coachClass,
    runMode: params.runMode,
    passengers: params.passengers.map((p) => ({
      fullName: p.fullName.trim(),
      age: p.age,
      gender: p.gender,
      idType: p.idType,
      idLast4: p.idLast4,
      seatId: p.seatId,
      accessibilityNeed: Boolean(p.accessibilityNeed),
    })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class ReservationService {
  async lockSeats(
    userId: string,
    payload: {
      scheduleId: number;
      travelDate: string;
      seatIds: number[];
      originCode?: string;
      destinationCode?: string;
      runMode?: RunMode;
    }
  ) {
    const runMode: RunMode = payload.runMode ?? 'LIVE';
    const lockResult = await withTransactionRetry(async (client) => {
      const run = await ensureTrainRunInTx(client, payload.scheduleId, payload.travelDate, runMode, true);
      const bounds = await reservationRepository.resolveRunSegmentBounds(
        client,
        run.id,
        payload.originCode,
        payload.destinationCode
      );

      await reservationRepository.purgeExpiredLocks(client);
      await reservationRepository.lockOrderedTrainSeats(client, run.train_id, payload.seatIds);

      const conflicts = await reservationRepository.findConflictingSegmentSeats(
        client,
        run.id,
        payload.seatIds,
        bounds.fromSeq,
        bounds.toSeq,
        userId
      );
      if (conflicts.bookedSeatLabels.length > 0) {
        throw createHttpError(`Seat(s) already occupied: ${conflicts.bookedSeatLabels.join(', ')}`, 409);
      }
      if (conflicts.lockedSeatIds.length > 0) {
        throw createHttpError('One or more selected seats are currently held by another passenger', 409);
      }

      await reservationRepository.replaceUserSegmentSeatLocks(client, {
        trainRunId: run.id,
        scheduleId: payload.scheduleId,
        travelDate: payload.travelDate,
        seatIds: payload.seatIds,
        fromSeq: bounds.fromSeq,
        toSeq: bounds.toSeq,
        userId,
        ttlMinutes: CORRIDOR_CONSTANTS.seatLockTtlMinutes,
      });

      return { trainRunId: run.id, fromSeq: bounds.fromSeq, toSeq: bounds.toSeq };
    });

    return {
      locked: true,
      trainRunId: lockResult.trainRunId,
      segmentRange: { fromStopSequence: lockResult.fromSeq, toStopSequence: lockResult.toSeq },
      seatIds: payload.seatIds,
      expiresInSeconds: CORRIDOR_CONSTANTS.seatLockTtlMinutes * 60,
    };
  }

  async createBooking(
    userId: string,
    payload: {
      scheduleId: number;
      originCode: string;
      destinationCode: string;
      travelDate: string;
      coachClass: CoachClass;
      idempotencyKey?: string;
      runMode?: RunMode;
      passengers: Array<{
        fullName: string;
        age: number;
        gender: 'MALE' | 'FEMALE' | 'OTHER';
        idType: 'AADHAAR' | 'PASSPORT' | 'PAN' | 'DRIVING_LICENSE';
        idLast4: string;
        seatId: number;
        accessibilityNeed: boolean;
      }>;
    }
  ) {
    const originCode = payload.originCode.toUpperCase();
    const destCode = payload.destinationCode.toUpperCase();
    const runMode: RunMode = payload.runMode ?? 'LIVE';

    if (originCode === destCode) {
      throw createHttpError('Origin and destination cannot be the same', 400);
    }

    const seatIds = payload.passengers.map((p) => p.seatId);
    if (new Set(seatIds).size !== seatIds.length) {
      throw createHttpError('Duplicate seat assignments in passenger list', 400);
    }

    const requestHash = payload.idempotencyKey
      ? computeBookingRequestHash({
          scheduleId: payload.scheduleId,
          originCode,
          destinationCode: destCode,
          travelDate: payload.travelDate,
          coachClass: payload.coachClass,
          runMode,
          passengers: payload.passengers,
        })
      : null;

    const txOutcome = await withTransactionRetry(async (client) => {
      const run = await ensureTrainRunInTx(client, payload.scheduleId, payload.travelDate, runMode, true);

      if (payload.idempotencyKey) {
        const existing = await reservationRepository.findExistingBookingByIdempotency(
          client,
          userId,
          payload.idempotencyKey
        );
        if (existing) {
          if (
            existing.idempotency_payload_hash &&
            requestHash &&
            existing.idempotency_payload_hash !== requestHash
          ) {
            const conflictErr = createHttpError(
              'Idempotency key has already been used with a different booking payload',
              409
            ) as Error & { statusCode: number; code?: string };
            conflictErr.code = 'IDEMPOTENCY_KEY_REUSE_MISMATCH';
            throw conflictErr;
          }
          return { bookingId: existing.id, idempotentReplay: true };
        }
      }

      const schedRes = await client.query<{
        id: number;
        train_id: number;
        train_number: string;
        train_name: string;
        base_fare_standard: number;
        base_fare_executive: number;
        base_fare_business: number;
      }>(
        `SELECT s.id, s.train_id, t.train_number, t.train_name,
                s.base_fare_standard, s.base_fare_executive, s.base_fare_business
         FROM schedules s
         JOIN trains t ON t.id = s.train_id
         WHERE s.id = $1`,
        [payload.scheduleId]
      );
      if (schedRes.rowCount === 0) {
        throw createHttpError('Schedule not found', 404);
      }
      const sched = schedRes.rows[0];

      const bounds = await reservationRepository.resolveRunSegmentBounds(
        client,
        run.id,
        originCode,
        destCode
      );

      await reservationRepository.purgeExpiredLocks(client);
      const seatMap = await reservationRepository.lockOrderedTrainSeats(client, sched.train_id, seatIds);

      const conflicts = await reservationRepository.findConflictingSegmentSeats(
        client,
        run.id,
        seatIds,
        bounds.fromSeq,
        bounds.toSeq,
        userId
      );
      if (conflicts.bookedSeatLabels.length > 0) {
        throw createHttpError(`Seat(s) already booked: ${conflicts.bookedSeatLabels.join(', ')}`, 409);
      }
      if (conflicts.lockedSeatIds.length > 0) {
        throw createHttpError('One or more seats are locked by another passenger', 409);
      }

      const segmentKm = computeSegmentKm(bounds.fromDistanceKm, bounds.toDistanceKm);
      const distanceRatio = computeDistanceRatio(segmentKm);
      const fareByClass: Record<CoachClass, number> = {
        STANDARD: sched.base_fare_standard,
        EXECUTIVE: sched.base_fare_executive,
        BUSINESS: sched.base_fare_business,
      };

      const seatFares = payload.passengers.map((p) => {
        const info = seatMap.get(p.seatId)!;
        const fare = computeCoachClassFareInr(fareByClass[info.coach_class], distanceRatio);
        return { passenger: p, info, fare };
      });
      const fareBreakdown = computeBookingFareBreakdown(seatFares.map((s) => s.fare));

      const assignedPlatform = bounds.assignedPlatform;
      const boardingGate = bounds.assignedGate;
      const boardingStatus =
        bounds.boardingWindowStatus === 'OPEN' || bounds.boardingWindowStatus === 'CLOSING_SOON'
          ? 'OPEN'
          : bounds.boardingWindowStatus === 'CLOSED'
            ? 'COMPLETED'
            : run.boarding_status;

      const bookingRef = generateBookingRef();
      const bRes = await client.query<{ id: string }>(
        `INSERT INTO bookings (
          booking_ref, user_id, schedule_id, train_run_id,
          origin_station_id, destination_station_id, origin_stop_sequence, destination_stop_sequence,
          travel_date, coach_class, journey_state, total_fare_inr, fare_breakdown,
          assigned_platform, boarding_gate, boarding_status, payment_status,
          idempotency_key, idempotency_payload_hash
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,'BOOKED',$11,$12,$13,$14,$15,'CONFIRMED',$16,$17)
        RETURNING id`,
        [
          bookingRef,
          userId,
          payload.scheduleId,
          run.id,
          bounds.fromStationId,
          bounds.toStationId,
          bounds.fromSeq,
          bounds.toSeq,
          payload.travelDate,
          payload.coachClass,
          fareBreakdown.totalFareInr,
          JSON.stringify(fareBreakdown),
          assignedPlatform,
          boardingGate,
          boardingStatus,
          payload.idempotencyKey ?? null,
          requestHash,
        ]
      );
      const newBookingId = bRes.rows[0].id;

      const seatLabels: string[] = [];
      for (const item of seatFares) {
        seatLabels.push(`${item.info.coach_code}-${item.info.seat_number}`);
        await client.query(
          `INSERT INTO passengers (
            booking_id, full_name, age, gender, id_type, id_last4,
            seat_id, coach_code, seat_number, passenger_fare_inr, accessibility_need
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            newBookingId,
            item.passenger.fullName.trim(),
            item.passenger.age,
            item.passenger.gender,
            item.passenger.idType,
            item.passenger.idLast4,
            item.passenger.seatId,
            item.info.coach_code,
            item.info.seat_number,
            item.fare,
            item.passenger.accessibilityNeed,
          ]
        );
      }

      await reservationRepository.insertBookingSeatSegments(client, {
        trainRunId: run.id,
        bookingId: newBookingId,
        seatIds,
        fromSeq: bounds.fromSeq,
        toSeq: bounds.toSeq,
      });

      await reservationRepository.consumeOverlappingUserSeatLocks(client, {
        trainRunId: run.id,
        seatIds,
        fromSeq: bounds.fromSeq,
        toSeq: bounds.toSeq,
        userId,
      });

      const ticketCode = `TKT-${bookingRef}`;
      const issuedAt = new Date().toISOString();
      const { qrPayload, qrSignature } = createSignedQrTicket({
        v: 1,
        ticketCode,
        bookingRef,
        trainNumber: sched.train_number,
        originCode,
        destinationCode: destCode,
        travelDate: payload.travelDate,
        seats: seatLabels,
        issuedAt,
      });

      await client.query(
        `INSERT INTO tickets (booking_id, ticket_code, qr_payload, qr_signature, status, issued_at)
         VALUES ($1, $2, $3, $4, 'VALID', $5)`,
        [newBookingId, ticketCode, qrPayload, qrSignature, issuedAt]
      );

      await client.query(
        `INSERT INTO journey_state_history (booking_id, from_state, to_state, reason, triggered_by)
         VALUES ($1, NULL, 'BOOKED', 'Booking confirmed & QR ticket issued', 'PASSENGER')`,
        [newBookingId]
      );

      await createNotification(
        {
          userId,
          bookingId: newBookingId,
          trainId: sched.train_id,
          trainRunId: run.id,
          eventType: 'BOOKING_CONFIRMED',
          priority: 'HIGH',
          title: `PRAVAHA — Booking Confirmed • ${bookingRef}`,
          body: `Your ${sched.train_name} (${sched.train_number}) ticket for ${originCode} → ${destCode} (${seatLabels.join(', ')}) at Platform ${assignedPlatform} is confirmed.`,
          action: {
            type: 'OPEN_PLATFORM_BOARDING',
            labelKey: 'action.view_boarding',
            params: {
              bookingId: newBookingId,
              stationCode: originCode,
            },
          },
          metadata: {
            bookingRef,
            trainRunId: run.id,
            trainNumber: sched.train_number,
            trainName: sched.train_name,
            originCode,
            destCode,
            platform: assignedPlatform,
            gate: boardingGate,
            seats: seatLabels,
          },
          dedupeKey: `BOOKING_CONFIRMED:${newBookingId}`,
        },
        client
      );

      const depRes = await client.query<{ scheduled_departure: string }>(
        `SELECT scheduled_departure
         FROM train_stops
         WHERE schedule_id = $1 AND station_id = $2
         LIMIT 1`,
        [payload.scheduleId, bounds.fromStationId]
      );
      if (depRes.rows[0]?.scheduled_departure) {
        await scheduleBookingRemindersInTx(client, {
          userId,
          bookingId: newBookingId,
          bookingRef,
          trainId: sched.train_id,
          trainRunId: run.id,
          trainNumber: sched.train_number,
          originCode,
          destCode,
          travelDate: payload.travelDate,
          departureTimeIst: depRes.rows[0].scheduled_departure,
          assignedPlatform,
          boardingGate,
        });
      }

      return { bookingId: newBookingId, idempotentReplay: false };
    });

    return {
      ...(await this.getBookingDetail(txOutcome.bookingId, userId))!,
      idempotentReplay: txOutcome.idempotentReplay,
    };
  }

  async listUserBookings(userId: string) {
    const rows = await reservationRepository.findHydratedBookingsByUser(userId);
    const railwayProvider = getRailwayDataProvider();
    const runIds = Array.from(
      new Set(
        rows
          .map((r) =>
            r.train_run_id !== null && r.train_run_id !== undefined
              ? parseInt(String(r.train_run_id), 10)
              : null
          )
          .filter((id): id is number => id !== null && Number.isFinite(id))
      )
    );
    const runEntries = await Promise.all(
      runIds.map(async (rid) => [rid, await railwayProvider.getRunSnapshot(rid)] as const)
    );
    const runMap = new Map(runEntries);

    return rows.map((r) => {
      const rid =
        r.train_run_id !== null && r.train_run_id !== undefined
          ? parseInt(String(r.train_run_id), 10)
          : null;
      return serializeHydratedBooking(r, rid ? (runMap.get(rid) ?? null) : null);
    });
  }

  async getBookingDetail(bookingId: string, userId?: string) {
    const row = await reservationRepository.findHydratedBookingById(bookingId, userId);
    if (!row) return null;
    const railwayProvider = getRailwayDataProvider();
    const sim = row.train_run_id
      ? await railwayProvider.getRunSnapshot(row.train_run_id)
      : await railwayProvider.getRunSnapshotBySchedule(
          row.schedule_id,
          formatDateOnly(row.travel_date),
          row.run_mode ?? 'LIVE'
        );
    return serializeHydratedBooking(row, sim);
  }

  async arriveAtStation(bookingId: string, userId: string) {
    const own = await query('SELECT id FROM bookings WHERE id = $1 AND user_id = $2', [bookingId, userId]);
    if (own.rowCount === 0) return null;

    await withTransactionRetry(async (client) => {
      await transitionBookingState(
        client,
        bookingId,
        'AT_STATION',
        'Passenger arrived at origin station concourse',
        'PASSENGER'
      );

      await enqueueOutboxEvent(client, {
        aggregateType: 'BOOKING',
        aggregateId: bookingId,
        eventType: 'BOOKING_UPDATED',
        targetRooms: [`user:${userId}`],
        payload: { bookingId, userId, journeyState: 'AT_STATION' },
      });
    });

    return this.getBookingDetail(bookingId, userId);
  }

  async boardBooking(bookingId: string, operatorUserId: string) {
    await withTransactionRetry(async (client) => {
      const bRes = await client.query<{
        id: string;
        user_id: string;
        schedule_id: number;
        train_run_id: number | null;
        journey_state: string;
        assigned_platform: number;
        boarding_gate: string;
        boarding_status: string;
        sim_boarding_status: string | null;
        stop_window_status: string | null;
        train_id: number;
        train_number: string;
      }>(
        `SELECT b.id, b.user_id, b.schedule_id, b.train_run_id, b.journey_state,
                b.assigned_platform, b.boarding_gate, b.boarding_status,
                tr.boarding_status as sim_boarding_status,
                trs.boarding_window_status as stop_window_status,
                t.id as train_id, t.train_number
         FROM bookings b
         JOIN schedules s ON s.id = b.schedule_id
         JOIN trains t ON t.id = s.train_id
         LEFT JOIN train_runs tr ON tr.id = b.train_run_id
         LEFT JOIN train_run_stops trs ON trs.train_run_id = b.train_run_id AND trs.stop_sequence = COALESCE(b.origin_stop_sequence, 1)
         WHERE b.id = $1
         FOR UPDATE OF b`,
        [bookingId]
      );

      if (bRes.rowCount === 0) {
        throw createHttpError('Booking not found', 404);
      }

      const b = bRes.rows[0];
      const isStopClosedOrUnopened =
        b.stop_window_status === 'NOT_OPEN' ||
        b.stop_window_status === 'CLOSED' ||
        (!b.stop_window_status && (b.sim_boarding_status || b.boarding_status) === 'NOT_STARTED');
      if (isStopClosedOrUnopened) {
        throw createHttpError(
          'Boarding has not opened yet for this train stop. Open boarding first in Operations Control.',
          409
        );
      }

      if (b.journey_state === 'BOOKED' || b.journey_state === 'AT_STATION') {
        await transitionBookingState(
          client,
          bookingId,
          'BOARDING',
          'Gate boarding active for passenger',
          'BOARDING_GATE'
        );
      }

      await transitionBookingState(
        client,
        bookingId,
        'ONBOARD',
        `Boarded via Platform ${b.assigned_platform}, Gate ${b.boarding_gate}`,
        `OPERATOR:${operatorUserId}`
      );

      await client.query(
        `UPDATE bookings SET boarding_status = 'COMPLETED', updated_at = NOW() WHERE id = $1`,
        [bookingId]
      );

      const ticketRes = await client.query<{ id: string }>(
        `SELECT id FROM tickets WHERE booking_id = $1`,
        [bookingId]
      );
      if (ticketRes.rowCount && ticketRes.rowCount > 0) {
        await client.query(
          `INSERT INTO boarding_records (booking_id, ticket_id, gate_scanned, platform_used, verified_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [bookingId, ticketRes.rows[0].id, b.boarding_gate, b.assigned_platform, `OPS_GATE:${operatorUserId}`]
        );
      }

      await enqueueOutboxEvent(client, {
        aggregateType: 'BOOKING',
        aggregateId: bookingId,
        eventType: 'PASSENGER_BOARDED',
        targetRooms: ['operations', `user:${b.user_id}`],
        payload: {
          bookingId,
          userId: b.user_id,
          scheduleId: b.schedule_id,
          ...(b.train_run_id ? { trainRunId: b.train_run_id } : {}),
          platform: b.assigned_platform,
          journeyState: 'ONBOARD',
        },
      });
    });

    const detail = await this.getBookingDetail(bookingId);
    return detail;
  }

  async cancelBooking(bookingId: string, userId: string) {
    await withTransactionRetry(async (client) => {
      const lookup = await client.query<{
        id: string;
        train_run_id: number | null;
        train_id: number;
      }>(
        `SELECT b.id, b.train_run_id, s.train_id
         FROM bookings b
         JOIN schedules s ON s.id = b.schedule_id
         WHERE b.id = $1 AND b.user_id = $2`,
        [bookingId, userId]
      );
      if (lookup.rowCount === 0) {
        throw createHttpError('Booking not found', 404);
      }

      // Common lock acquisition order shared with /lock-seats and createBooking:
      // 1) train_runs FOR UPDATE -> 2) ordered seats FOR UPDATE -> 3) bookings FOR UPDATE
      if (lookup.rows[0].train_run_id) {
        await client.query(`SELECT id FROM train_runs WHERE id = $1 FOR UPDATE`, [
          lookup.rows[0].train_run_id,
        ]);
      }
      const paxSeats = await client.query<{ seat_id: number }>(
        `SELECT seat_id FROM passengers WHERE booking_id = $1`,
        [bookingId]
      );
      const seatIds = paxSeats.rows.map((r) => r.seat_id);
      if (seatIds.length > 0) {
        await reservationRepository.lockOrderedTrainSeats(client, lookup.rows[0].train_id, seatIds);
      }

      const own = await client.query('SELECT id FROM bookings WHERE id = $1 AND user_id = $2 FOR UPDATE', [
        bookingId,
        userId,
      ]);
      if (own.rowCount === 0) {
        throw createHttpError('Booking not found', 404);
      }

      await transitionBookingState(
        client,
        bookingId,
        'CANCELLED',
        'Cancelled by passenger',
        'PASSENGER'
      );

      await reservationRepository.releaseBookingSeatSegments(client, bookingId);
      await client.query(`UPDATE tickets SET status = 'CANCELLED' WHERE booking_id = $1`, [bookingId]);
      await cancelBookingRemindersInTx(client, bookingId);

      const cancelInfo = await client.query<{
        booking_ref: string;
        train_id: number;
        train_number: string;
      }>(
        `SELECT b.booking_ref, s.train_id, t.train_number
         FROM bookings b
         JOIN schedules s ON s.id = b.schedule_id
         JOIN trains t ON t.id = s.train_id
         WHERE b.id = $1`,
        [bookingId]
      );
      if (cancelInfo.rows[0]) {
        await createNotification(
          {
            userId,
            bookingId,
            trainId: cancelInfo.rows[0].train_id,
            trainRunId: lookup.rows[0].train_run_id,
            eventType: 'BOOKING_CANCELLED',
            priority: 'HIGH',
            title: `Booking Cancelled • ${cancelInfo.rows[0].booking_ref}`,
            body: `Your booking ${cancelInfo.rows[0].booking_ref} for Train ${cancelInfo.rows[0].train_number} has been cancelled and seats released.`,
            metadata: {
              bookingRef: cancelInfo.rows[0].booking_ref,
              trainNumber: cancelInfo.rows[0].train_number,
            },
            dedupeKey: `BOOKING_CANCELLED:${bookingId}`,
          },
          client
        );
      }

      await enqueueOutboxEvent(client, {
        aggregateType: 'BOOKING',
        aggregateId: bookingId,
        eventType: 'BOOKING_UPDATED',
        targetRooms: [`user:${userId}`],
        payload: { bookingId, userId, journeyState: 'CANCELLED' },
      });
    });

    return this.getBookingDetail(bookingId, userId);
  }

  async requestAssistance(bookingId: string, userId: string, note?: string) {
    const checkRes = await query<{ id: string; journey_state: JourneyState }>(
      `SELECT id, journey_state FROM bookings WHERE id = $1 AND user_id = $2`,
      [bookingId, userId]
    );
    if (checkRes.rowCount === 0) return null;
    if (
      checkRes.rows[0].journey_state === 'CANCELLED' ||
      checkRes.rows[0].journey_state === 'COMPLETED'
    ) {
      throw createHttpError(
        `Cannot request assistance for ${checkRes.rows[0].journey_state} booking`,
        409
      );
    }

    const resolvedNote = note?.trim() || 'Wheelchair & step-free escort requested';
    await query(
      `UPDATE bookings
       SET assistance_requested = TRUE,
           assistance_note = COALESCE(NULLIF(assistance_note, ''), $3),
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [bookingId, userId, resolvedNote]
    );
    return this.getBookingDetail(bookingId, userId);
  }

  async getTicketForBooking(bookingId: string, userId: string) {
    const found = await reservationRepository.findTicketWithBookingByBookingId(bookingId, userId);
    if (!found) return null;
    const { row: r, passengers } = found;
    return {
      id: r.id,
      ticketCode: r.ticket_code,
      bookingId: r.booking_id,
      bookingRef: r.booking_ref,
      qrPayload: r.qr_payload,
      qrSignature: r.qr_signature,
      status: r.status,
      journeyState: r.journey_state,
      trainNumber: r.train_number,
      trainName: r.train_name,
      originCode: r.origin_code,
      originName: r.origin_name,
      departureTime: r.departure_time,
      destinationCode: r.destination_code,
      destinationName: r.destination_name,
      arrivalTime: r.arrival_time,
      travelDate:
        typeof r.travel_date === 'string'
          ? r.travel_date.slice(0, 10)
          : r.travel_date.toISOString().slice(0, 10),
      assignedPlatform: r.assigned_platform,
      boardingGate: r.boarding_gate,
      boardingStatus: r.boarding_status,
      passengers: passengers.map((p) => ({
        fullName: p.full_name,
        coachCode: p.coach_code,
        seatNumber: p.seat_number,
        age: p.age,
        gender: p.gender,
      })),
    };
  }

  async verifyTicketReadOnly(qrPayload: string, caller: { userId: string; role: UserRole }) {
    const sigCheck = verifySignedQrTicket(qrPayload);
    if (!sigCheck.valid || !sigCheck.data) {
      return {
        status: 400,
        body: {
          valid: false,
          code: sigCheck.tampered ? 'TAMPERED_TICKET' : 'INVALID_TICKET',
          reason: sigCheck.reason || 'Invalid QR ticket',
        },
      };
    }

    const row = await reservationRepository.findTicketByCodeForVerification(sigCheck.data.ticketCode);
    if (!row) {
      return {
        status: 404,
        body: {
          valid: false,
          code: 'INVALID_TICKET',
          reason: 'Ticket not found in PRAVAHA registry',
        },
      };
    }

    if (caller.role !== 'OPERATIONS_ADMIN' && row.user_id !== caller.userId) {
      return {
        status: 403,
        body: {
          valid: false,
          code: 'FORBIDDEN',
          error: 'You do not have permission to verify this ticket',
        },
      };
    }

    if (row.qr_signature !== sigCheck.signature) {
      return {
        status: 400,
        body: {
          valid: false,
          code: 'TAMPERED_TICKET',
          reason: 'Tampered QR ticket: signature mismatch',
        },
      };
    }

    if (row.status === 'CANCELLED' || row.journey_state === 'CANCELLED') {
      return {
        status: 409,
        body: {
          valid: false,
          code: 'CANCELLED_BOOKING',
          reason: 'Ticket has been cancelled',
          ticketStatus: row.status,
        },
      };
    }

    return {
      status: 200,
      body: {
        valid: true,
        readOnly: true,
        ticket: {
          ticketCode: row.ticket_code,
          bookingId: row.booking_id,
          bookingRef: row.booking_ref,
          status: row.status,
          journeyState: row.journey_state,
          trainNumber: row.train_number,
          trainName: row.train_name,
          assignedPlatform: row.assigned_platform,
          boardingGate: row.boarding_gate,
        claims: sigCheck.data,
        },
      },
    };
  }

  /**
   * Atomically executes passenger-confirmed journey recovery rebooking:
   * locks original & target train runs in ascending ID order, checks segment availability on the
   * target run, books replacement seats + QR ticket, cancels old booking, frees old segments,
   * and marks the recovery offer ACCEPTED inside a single PostgreSQL transaction.
   */
  async executeRecoverySwap(input: {
    originalBookingId: string;
    userId: string;
    targetScheduleId: number;
    targetTrainRunId: number;
    coachClass: CoachClass;
    recoveryOfferId: string;
  }) {
    const newBookingId = await withTransactionRetry(async (client) => {
      // Lock the recovery offer row first so concurrent acceptance requests serialize cleanly
      const offerLock = await client.query<{
        id: string;
        user_id: string;
        status: string;
        expires_at: string;
        is_self_service_confirmable: boolean;
        requires_operator_assistance: boolean;
      }>(
        `SELECT id, user_id, status, expires_at, is_self_service_confirmable, requires_operator_assistance
         FROM journey_recovery_offers
         WHERE id = $1
         FOR UPDATE`,
        [input.recoveryOfferId]
      );
      if (offerLock.rowCount === 0) {
        throw createHttpError('Recovery offer not found', 404);
      }
      const lockedOffer = offerLock.rows[0];
      if (lockedOffer.user_id !== input.userId) {
        throw createHttpError('Not authorized to accept this recovery offer', 403);
      }
      if (lockedOffer.status !== 'OFFERED') {
        throw createHttpError(
          `Recovery offer cannot be accepted in status ${lockedOffer.status}`,
          409
        );
      }
      if (new Date(lockedOffer.expires_at).getTime() <= Date.now()) {
        await client.query(
          `UPDATE journey_recovery_offers SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1`,
          [input.recoveryOfferId]
        );
        throw createHttpError('Recovery offer has expired; refresh recovery options', 409);
      }
      if (!lockedOffer.is_self_service_confirmable || lockedOffer.requires_operator_assistance) {
        throw createHttpError(
          'This recovery suggestion requires operator assistance and cannot be self-confirmed directly',
          400
        );
      }

      const origRes = await client.query<{
        id: string;
        user_id: string;
        schedule_id: number;
        train_run_id: number;
        train_id: number;
        origin_code: string;
        dest_code: string;
        travel_date: string;
        journey_state: JourneyState;
        run_mode: 'LIVE' | 'SANDBOX';
      }>(
        `SELECT b.id, b.user_id, b.schedule_id, b.train_run_id, s.train_id,
                os.code AS origin_code, ds.code AS dest_code,
                TO_CHAR(b.travel_date, 'YYYY-MM-DD') AS travel_date,
                b.journey_state, tr.run_mode
         FROM bookings b
         JOIN schedules s ON s.id = b.schedule_id
         JOIN train_runs tr ON tr.id = b.train_run_id
         JOIN stations os ON os.id = b.origin_station_id
         JOIN stations ds ON ds.id = b.destination_station_id
         WHERE b.id = $1`,
        [input.originalBookingId]
      );

      if (origRes.rowCount === 0) {
        throw createHttpError('Original booking not found', 404);
      }
      const orig = origRes.rows[0];
      if (orig.user_id !== input.userId) {
        throw createHttpError('Not authorized to modify this reservation', 403);
      }
      if (!['BOOKED', 'AT_STATION', 'BOARDING'].includes(orig.journey_state)) {
        throw createHttpError(
          `Cannot apply recovery swap to booking in state ${orig.journey_state}`,
          409
        );
      }

      const targetSchedRes = await client.query<{
        id: number;
        train_id: number;
        train_number: string;
        train_name: string;
        base_fare_standard: number;
        base_fare_executive: number;
        base_fare_business: number;
      }>(
        `SELECT s.id, s.train_id, t.train_number, t.train_name,
                s.base_fare_standard, s.base_fare_executive, s.base_fare_business
         FROM schedules s
         JOIN trains t ON t.id = s.train_id
         WHERE s.id = $1`,
        [input.targetScheduleId]
      );
      if (targetSchedRes.rowCount === 0) {
        throw createHttpError('Candidate schedule not found', 404);
      }
      const targetSched = targetSchedRes.rows[0];

      // Deterministic train_run lock order (ascending ID) prevents deadlocks
      const runIdsToLock = Array.from(new Set([orig.train_run_id, input.targetTrainRunId])).sort(
        (a, b) => a - b
      );
      for (const rId of runIdsToLock) {
        await client.query(`SELECT id FROM train_runs WHERE id = $1 FOR UPDATE`, [rId]);
      }

      const targetRunRes = await client.query<{ phase: string; boarding_status: string }>(
        `SELECT phase, boarding_status FROM train_runs WHERE id = $1`,
        [input.targetTrainRunId]
      );
      if (targetRunRes.rowCount === 0) {
        throw createHttpError('Candidate train run not found', 404);
      }
      const targetRun = targetRunRes.rows[0];
      if (targetRun.phase === 'CANCELLED' || targetRun.phase === 'ARRIVED') {
        throw createHttpError('Candidate train run is no longer open for booking', 409);
      }

      const origPassengersRes = await client.query<{
        full_name: string;
        age: number;
        gender: 'MALE' | 'FEMALE' | 'OTHER';
        id_type: 'AADHAAR' | 'PASSPORT' | 'PAN' | 'DRIVING_LICENSE';
        id_last4: string;
        seat_id: number;
        accessibility_need: boolean;
      }>(
        `SELECT full_name, age, gender, id_type, id_last4, seat_id, accessibility_need
         FROM passengers
         WHERE booking_id = $1
         ORDER BY id ASC`,
        [input.originalBookingId]
      );
      const origPassengers = origPassengersRes.rows;
      if (origPassengers.length === 0) {
        throw createHttpError('No passengers found on original booking', 400);
      }

      const bounds = await reservationRepository.resolveRunSegmentBounds(
        client,
        input.targetTrainRunId,
        orig.origin_code,
        orig.dest_code
      );
      if (!bounds) {
        throw createHttpError('Candidate train does not serve your origin-destination segment', 409);
      }
      if (bounds.boardingWindowStatus === 'CLOSED') {
        throw createHttpError('Candidate train boarding window has already closed', 409);
      }

      // Find contiguous available seats on target run in requested class (prefer accessible seats when needed)
      const needsAccessible = origPassengers.some((p) => p.accessibility_need);
      const freeSeatsRes = await client.query<{
        id: number;
        coach_code: string;
        seat_number: string;
        coach_class: CoachClass;
      }>(
        `SELECT s.id, c.coach_code, s.seat_number, c.coach_class
         FROM seats s
         JOIN coaches c ON c.id = s.coach_id
         WHERE c.train_id = $1
           AND c.coach_class = $2
           AND NOT EXISTS (
             SELECT 1 FROM booking_seat_segments bss
             WHERE bss.train_run_id = $3
               AND bss.seat_id = s.id
               AND bss.segment_index >= $4
               AND bss.segment_index < $5
           )
           AND NOT EXISTS (
             SELECT 1 FROM seat_lock_segments sls
             WHERE sls.train_run_id = $3
               AND sls.seat_id = s.id
               AND sls.segment_index >= $4
               AND sls.segment_index < $5
               AND sls.expires_at > NOW()
               AND sls.locked_by_user_id != $6
           )
         ORDER BY ${needsAccessible ? 's.is_accessible DESC,' : ''} c.position_index ASC, s.row_num ASC, s.id ASC
         LIMIT $7`,
        [
          targetSched.train_id,
          input.coachClass,
          input.targetTrainRunId,
          bounds.fromSeq,
          bounds.toSeq,
          input.userId,
          origPassengers.length,
        ]
      );

      if (freeSeatsRes.rows.length < origPassengers.length) {
        throw createHttpError(
          `Only ${freeSeatsRes.rows.length} seats remain in ${input.coachClass} on candidate train; request station assistance instead.`,
          409
        );
      }

      const targetSeats = freeSeatsRes.rows;
      const targetSeatIds = targetSeats.map((s) => s.id);
      const origSeatIds = origPassengers.map((p) => p.seat_id);

      // Lock original & candidate seats cleanly in ascending order per train
      if (orig.train_id === targetSched.train_id) {
        await reservationRepository.lockOrderedTrainSeats(
          client,
          orig.train_id,
          Array.from(new Set([...origSeatIds, ...targetSeatIds]))
        );
      } else {
        await reservationRepository.lockOrderedTrainSeats(client, orig.train_id, origSeatIds);
        await reservationRepository.lockOrderedTrainSeats(client, targetSched.train_id, targetSeatIds);
      }

      // Cancel original booking & release original segments
      await transitionBookingState(
        client,
        input.originalBookingId,
        'CANCELLED',
        `Recovered to Train ${targetSched.train_number} (offer ${input.recoveryOfferId})`,
        `PASSENGER_RECOVERY:${input.userId}`
      );
      await reservationRepository.releaseBookingSeatSegments(client, input.originalBookingId);
      await client.query(`UPDATE tickets SET status = 'CANCELLED' WHERE booking_id = $1`, [
        input.originalBookingId,
      ]);

      const segmentKm = computeSegmentKm(bounds.fromDistanceKm, bounds.toDistanceKm);
      const distanceRatio = computeDistanceRatio(segmentKm);
      const fareByClass: Record<CoachClass, number> = {
        STANDARD: targetSched.base_fare_standard,
        EXECUTIVE: targetSched.base_fare_executive,
        BUSINESS: targetSched.base_fare_business,
      };
      const perPaxFare = computeCoachClassFareInr(fareByClass[input.coachClass], distanceRatio);
      const fareBreakdown = computeBookingFareBreakdown(origPassengers.map(() => perPaxFare));
      const newBookingRef = generateBookingRef();

      const newBookingRes = await client.query<{ id: string }>(
        `INSERT INTO bookings (
          booking_ref, user_id, schedule_id, train_run_id,
          origin_station_id, destination_station_id, origin_stop_sequence, destination_stop_sequence,
          travel_date, coach_class, journey_state, total_fare_inr, fare_breakdown,
          assigned_platform, boarding_gate, boarding_status, payment_status
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,'BOOKED',$11,$12,$13,$14,$15,'CONFIRMED')
        RETURNING id`,
        [
          newBookingRef,
          input.userId,
          input.targetScheduleId,
          input.targetTrainRunId,
          bounds.fromStationId,
          bounds.toStationId,
          bounds.fromSeq,
          bounds.toSeq,
          orig.travel_date,
          input.coachClass,
          fareBreakdown.totalFareInr,
          JSON.stringify(fareBreakdown),
          bounds.assignedPlatform,
          bounds.assignedGate,
          bounds.boardingWindowStatus === 'OPEN' || bounds.boardingWindowStatus === 'CLOSING_SOON'
            ? 'OPEN'
            : targetRun.boarding_status,
        ]
      );
      const createdId = newBookingRes.rows[0].id;

      const seatLabels: string[] = [];
      for (let i = 0; i < origPassengers.length; i += 1) {
        const pax = origPassengers[i];
        const seat = targetSeats[i];
        seatLabels.push(`${seat.coach_code}-${seat.seat_number}`);
        await client.query(
          `INSERT INTO passengers (
            booking_id, full_name, age, gender, id_type, id_last4,
            seat_id, coach_code, seat_number, passenger_fare_inr, accessibility_need
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            createdId,
            pax.full_name,
            pax.age,
            pax.gender,
            pax.id_type,
            pax.id_last4,
            seat.id,
            seat.coach_code,
            seat.seat_number,
            perPaxFare,
            pax.accessibility_need,
          ]
        );
      }

      await reservationRepository.insertBookingSeatSegments(client, {
        trainRunId: input.targetTrainRunId,
        bookingId: createdId,
        seatIds: targetSeatIds,
        fromSeq: bounds.fromSeq,
        toSeq: bounds.toSeq,
      });

      const ticketCode = `TKT-${newBookingRef}`;
      const issuedAt = new Date().toISOString();
      const { qrPayload, qrSignature } = createSignedQrTicket({
        v: 1,
        ticketCode,
        bookingRef: newBookingRef,
        trainNumber: targetSched.train_number,
        originCode: orig.origin_code,
        destinationCode: orig.dest_code,
        travelDate: orig.travel_date,
        seats: seatLabels,
        issuedAt,
      });

      await client.query(
        `INSERT INTO tickets (booking_id, ticket_code, qr_payload, qr_signature, status, issued_at)
         VALUES ($1, $2, $3, $4, 'VALID', $5)`,
        [createdId, ticketCode, qrPayload, qrSignature, issuedAt]
      );

      await client.query(
        `INSERT INTO journey_state_history (booking_id, from_state, to_state, reason, triggered_by)
         VALUES ($1, NULL, 'BOOKED', $2, $3)`,
        [
          createdId,
          `RECOVERY_REBOOKED from ${input.originalBookingId}`,
          `PASSENGER_RECOVERY:${input.userId}`,
        ]
      );

      await client.query(
        `UPDATE journey_recovery_offers
         SET status = 'ACCEPTED',
             confirmed_booking_id = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [input.recoveryOfferId, createdId]
      );
      await client.query(
        `UPDATE journey_recovery_offers
         SET status = 'SUPERSEDED',
             updated_at = NOW()
         WHERE booking_id = $1 AND id != $2 AND status = 'OFFERED'`,
        [input.originalBookingId, input.recoveryOfferId]
      );

      await enqueueOutboxEvent(client, {
        aggregateType: 'BOOKING',
        aggregateId: createdId,
        eventType: 'BOOKING_CREATED',
        targetRooms: [`user:${input.userId}`],
        payload: {
          bookingId: createdId,
          userId: input.userId,
          trainRunId: input.targetTrainRunId,
          replacedBookingId: input.originalBookingId,
        },
      });

      return createdId;
    });

    return this.getBookingDetail(newBookingId, input.userId);
  }
}

export const reservationService = new ReservationService();
