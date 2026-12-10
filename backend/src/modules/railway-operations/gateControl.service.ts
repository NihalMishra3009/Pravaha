import { JourneyState } from '@pravaha/contracts';
import { withTransaction } from '../../db/pool';
import { enqueueOutboxEvent } from '../../realtime/outbox';
import { transitionBookingState } from '../journey-lifecycle';
import { createNotification } from '../communication';
import { verifySignedQrTicket } from '../reservation-ticketing';

export class GateControlService {
  async scanGateTicket(
    body: {
      qrPayload?: string;
      bookingRef?: string;
      expectedScheduleId?: number;
      gateId?: string;
      gateStationCode?: string;
      autoOpenBoarding?: boolean;
    },
    operatorUserId: string
  ) {
    let bookingLookupCol: 'booking_ref' | 'ticket_code' = 'booking_ref';
    let bookingLookupVal = body.bookingRef?.trim().toUpperCase() || '';
    let verifiedSignature: string | undefined;

    if (body.qrPayload?.trim()) {
      const qrCheck = verifySignedQrTicket(body.qrPayload.trim());
      if (!qrCheck.valid || !qrCheck.data) {
        return {
          status: 400,
          body: {
            valid: false,
            code: qrCheck.tampered ? 'TAMPERED_TICKET' : 'INVALID_TICKET',
            message: qrCheck.reason || 'Invalid QR ticket payload',
          },
        };
      }
      bookingLookupCol = 'ticket_code';
      bookingLookupVal = qrCheck.data.ticketCode;
      verifiedSignature = qrCheck.signature;
    }

    const found = await withTransaction(async (client) => {
      const bRes = await client.query<{
        booking_id: string;
        booking_ref: string;
        user_id: string;
        schedule_id: number;
        journey_state: JourneyState;
        assigned_platform: number;
        boarding_gate: string;
        boarding_status: string;
        sim_boarding_status: string | null;
        stop_window_status: string | null;
        stop_id: number | null;
        origin_stop_sequence: number | null;
        train_id: number;
        train_run_id: number | null;
        train_number: string;
        train_name: string;
        origin_code: string;
        dest_code: string;
        ticket_id: string;
        ticket_code: string;
        ticket_status: string;
        qr_signature: string;
      }>(
        `SELECT
           b.id as booking_id, b.booking_ref, b.user_id, b.schedule_id, b.journey_state,
           b.assigned_platform, b.boarding_gate, b.boarding_status, b.origin_stop_sequence,
           tr.boarding_status as sim_boarding_status,
           trs.id as stop_id, trs.boarding_window_status as stop_window_status,
           t.id as train_id, b.train_run_id, t.train_number, t.train_name,
           orig.code as origin_code, dest.code as dest_code,
           tk.id as ticket_id, tk.ticket_code, tk.status as ticket_status, tk.qr_signature
         FROM bookings b
         JOIN schedules s ON s.id = b.schedule_id
         JOIN trains t ON t.id = s.train_id
         JOIN stations orig ON orig.id = b.origin_station_id
         JOIN stations dest ON dest.id = b.destination_station_id
         JOIN tickets tk ON tk.booking_id = b.id
         LEFT JOIN train_runs tr ON tr.id = b.train_run_id
         LEFT JOIN train_run_stops trs ON trs.train_run_id = b.train_run_id AND trs.stop_sequence = COALESCE(b.origin_stop_sequence, 1)
         WHERE ${bookingLookupCol === 'ticket_code' ? 'tk.ticket_code = $1' : 'b.booking_ref = $1'}
         FOR UPDATE OF b`,
        [bookingLookupVal]
      );

      if (bRes.rowCount === 0) {
        return { outcome: 'INVALID_TICKET' as const, message: 'Ticket or booking reference not found' };
      }
      const b = bRes.rows[0];

      if (verifiedSignature && b.qr_signature !== verifiedSignature) {
        return {
          outcome: 'TAMPERED_TICKET' as const,
          message: 'Tampered QR ticket: cryptographic signature mismatch',
          row: b,
        };
      }

      if (b.journey_state === 'CANCELLED' || b.ticket_status === 'CANCELLED') {
        return { outcome: 'CANCELLED_BOOKING' as const, message: `Booking ${b.booking_ref} has been cancelled`, row: b };
      }

      if (body.expectedScheduleId && b.schedule_id !== body.expectedScheduleId) {
        return {
          outcome: 'WRONG_TRAIN' as const,
          message: `Ticket is for Train ${b.train_number} (${b.origin_code}→${b.dest_code}), not the selected gate train`,
          row: b,
        };
      }

      if (
        body.gateStationCode &&
        body.gateStationCode.trim().toUpperCase() !== b.origin_code
      ) {
        return {
          outcome: 'NOT_ELIGIBLE_FOR_BOARDING' as const,
          message: `Ticket boards at ${b.origin_code}, not gate station ${body.gateStationCode.trim().toUpperCase()}`,
          row: b,
        };
      }

      if (['ONBOARD', 'ARRIVING', 'COMPLETED'].includes(b.journey_state)) {
        return {
          outcome: 'ALREADY_BOARDED' as const,
          message: `Passenger already boarded (${b.journey_state}) — duplicate gate scan blocked`,
          row: b,
        };
      }

      const stopWindow = b.stop_window_status;
      if (stopWindow === 'NOT_OPEN' || (!stopWindow && (b.sim_boarding_status || b.boarding_status) === 'NOT_STARTED')) {
        if (body.autoOpenBoarding && b.train_run_id) {
          if (b.stop_id) {
            await client.query(
              `UPDATE train_run_stops SET boarding_window_status = 'OPEN' WHERE id = $1`,
              [b.stop_id]
            );
          }
          await client.query(
            `UPDATE train_runs
             SET boarding_status = 'OPEN',
                 phase = CASE WHEN phase = 'SCHEDULED' THEN 'BOARDING' ELSE phase END,
                 updated_at = NOW()
             WHERE id = $1`,
            [b.train_run_id]
          );
        } else {
          return {
            outcome: 'NOT_ELIGIBLE_FOR_BOARDING' as const,
            message: `Boarding has not opened yet for Train ${b.train_number} at ${b.origin_code}. Open boarding first.`,
            row: b,
          };
        }
      } else if (stopWindow === 'CLOSED' || (!stopWindow && b.sim_boarding_status === 'COMPLETED')) {
        return {
          outcome: 'NOT_ELIGIBLE_FOR_BOARDING' as const,
          message: `Boarding gate is closed for Train ${b.train_number} at ${b.origin_code} (train has already departed).`,
          row: b,
        };
      }

      if (b.journey_state === 'BOOKED' || b.journey_state === 'AT_STATION') {
        await transitionBookingState(
          client,
          b.booking_id,
          'BOARDING',
          'Validated at operator QR boarding gate',
          `OPERATOR:${operatorUserId}`
        );
      }

      await transitionBookingState(
        client,
        b.booking_id,
        'ONBOARD',
        `Boarded via Operator Gate ${body.gateId || b.boarding_gate}`,
        `OPERATOR:${operatorUserId}`
      );

      const usedGate = body.gateId?.trim() || b.boarding_gate;
      await client.query(
        `UPDATE bookings SET boarding_status = 'COMPLETED', updated_at = NOW() WHERE id = $1`,
        [b.booking_id]
      );
      await client.query(`UPDATE tickets SET validated_at = NOW() WHERE id = $1`, [b.ticket_id]);
      await client.query(
        `INSERT INTO boarding_records (booking_id, ticket_id, gate_scanned, platform_used, verified_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [b.booking_id, b.ticket_id, usedGate, b.assigned_platform, `OPS_SCAN:${operatorUserId}`]
      );
      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'PASSENGER_BOARDED', $4, $5)`,
        [
          b.schedule_id,
          b.train_run_id,
          b.train_id,
          JSON.stringify({ bookingRef: b.booking_ref, gate: usedGate, platform: b.assigned_platform }),
          `OPERATOR:${operatorUserId}`,
        ]
      );

      const paxRes = await client.query<{ full_name: string; coach_code: string; seat_number: string }>(
        `SELECT full_name, coach_code, seat_number FROM passengers WHERE booking_id = $1`,
        [b.booking_id]
      );

      const seatSummary = paxRes.rows.map((p) => `${p.coach_code}-${p.seat_number}`).join(', ');
      await createNotification(
        {
          userId: b.user_id,
          bookingId: b.booking_id,
          trainId: b.train_id,
          eventType: 'PASSENGER_BOARDED',
          title: `Boarded • Train ${b.train_number}`,
          body: `Gate ${usedGate} verified your QR pass (${seatSummary || b.booking_ref}). Live Journey Mode is now active.`,
          metadata: {
            scheduleId: b.schedule_id,
            bookingRef: b.booking_ref,
            trainNumber: b.train_number,
            seatSummary: seatSummary || b.booking_ref,
            platform: b.assigned_platform,
            gate: usedGate,
            journeyState: 'ONBOARD',
          },
          dedupeKey: `PASSENGER_BOARDED:${b.booking_id}`,
        },
        client
      );

      await enqueueOutboxEvent(client, {
        aggregateType: 'BOOKING',
        aggregateId: b.booking_id,
        eventType: 'PASSENGER_BOARDED',
        targetRooms: ['operations', `user:${b.user_id}`],
        payload: {
          bookingId: b.booking_id,
          bookingRef: b.booking_ref,
          userId: b.user_id,
          scheduleId: b.schedule_id,
          ...(b.train_run_id
            ? { trainRunId: parseInt(String(b.train_run_id), 10) }
            : {}),
          platform: b.assigned_platform,
          gate: usedGate,
          journeyState: 'ONBOARD',
        },
      });

      return {
        outcome: 'VALID_BOARDED' as const,
        message: `Boarding approved for ${b.booking_ref} • Train ${b.train_number}`,
        row: b,
        usedGate,
        passengers: paxRes.rows,
      };
    });

    if (found.outcome !== 'VALID_BOARDED') {
      const status =
        found.outcome === 'INVALID_TICKET' || found.outcome === 'TAMPERED_TICKET'
          ? 400
          : found.outcome === 'WRONG_TRAIN' ||
            found.outcome === 'CANCELLED_BOOKING' ||
            found.outcome === 'ALREADY_BOARDED' ||
            found.outcome === 'NOT_ELIGIBLE_FOR_BOARDING'
          ? 409
          : 400;
      return {
        status,
        body: {
          valid: false,
          code: found.outcome,
          message: found.message,
          bookingRef: found.row?.booking_ref,
          trainNumber: found.row?.train_number,
          journeyState: found.row?.journey_state,
        },
      };
    }

    const b = found.row;

    return {
      status: 200,
      body: {
        valid: true,
        code: 'VALID_TICKET',
        message: found.message,
        ticket: {
          ticketCode: b.ticket_code,
          bookingId: b.booking_id,
          bookingRef: b.booking_ref,
          trainNumber: b.train_number,
          trainName: b.train_name,
          originCode: b.origin_code,
          destinationCode: b.dest_code,
          assignedPlatform: b.assigned_platform,
          boardingGate: found.usedGate,
          journeyState: 'ONBOARD',
          passengers: found.passengers,
        },
      },
    };
  }
}

export const gateControlService = new GateControlService();
