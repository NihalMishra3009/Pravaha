import { PoolClient } from 'pg';
import { withTransaction } from '../../db/pool';
import { createNotification } from './notification.service';

export interface ScheduleBookingRemindersInput {
  userId: string;
  bookingId: string;
  bookingRef: string;
  trainId: number;
  trainRunId: number;
  trainNumber: string;
  originCode: string;
  destCode: string;
  travelDate: string; // YYYY-MM-DD
  departureTimeIst: string; // HH:MM
  assignedPlatform: number;
  boardingGate: string;
}

/** Parses an IST date + HH:MM departure timestamp into a UTC Date object cleanly. */
export function parseIstDepartureDate(travelDate: string, departureTimeIst: string): Date | null {
  const dateMatch = /^\d{4}-\d{2}-\d{2}$/.test(travelDate.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(departureTimeIst.trim());
  if (!dateMatch || !timeMatch) return null;
  const iso = `${travelDate.trim()}T${timeMatch[1]}:${timeMatch[2]}:00+05:30`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function scheduleBookingRemindersInTx(
  client: PoolClient,
  input: ScheduleBookingRemindersInput
): Promise<void> {
  const departureAt = parseIstDepartureDate(input.travelDate, input.departureTimeIst);
  if (!departureAt) return;

  const nowMs = Date.now();
  const candidates = [
    {
      eventType: 'DEPARTURE_REMINDER',
      dedupeKey: `SCHED_DEP_REMINDER:${input.bookingId}`,
      offsetMinutes: 60,
      priority: 'HIGH' as const,
      title: `Departure Reminder • Train ${input.trainNumber}`,
      body: `Train ${input.trainNumber} (${input.originCode} → ${input.destCode}) departs at ${input.departureTimeIst} IST from Platform ${input.assignedPlatform}. Ref: ${input.bookingRef}.`,
      actionType: 'OPEN_PLATFORM_BOARDING',
      actionLabelKey: 'action.view_boarding',
    },
    {
      eventType: 'BOARDING_STARTED',
      dedupeKey: `SCHED_BOARDING_REMINDER:${input.bookingId}`,
      offsetMinutes: 20,
      priority: 'HIGH' as const,
      title: `Boarding Reminder • Train ${input.trainNumber}`,
      body: `Proceed to Platform ${input.assignedPlatform} (Gate ${input.boardingGate}) for Train ${input.trainNumber} departure at ${input.departureTimeIst} IST.`,
      actionType: 'OPEN_TICKET_QR',
      actionLabelKey: 'action.open_qr_ticket',
    },
  ];

  for (const item of candidates) {
    const fireAtMs = departureAt.getTime() - item.offsetMinutes * 60_000;
    // Only schedule reminders whose scheduled window is still ahead of departure (skip past journeys)
    if (departureAt.getTime() <= nowMs) continue;
    const scheduledFor = new Date(Math.max(nowMs + 30_000, fireAtMs));

    await client.query(
      `INSERT INTO scheduled_notifications (
         user_id, booking_id, train_id, train_run_id, event_type, scheduled_for, status,
         dedupe_key, title, body, priority, action_type, action_label_key, action_params, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, 'PENDING', $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb)
       ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
      [
        input.userId,
        input.bookingId,
        input.trainId,
        input.trainRunId,
        item.eventType,
        scheduledFor.toISOString(),
        item.dedupeKey,
        item.title,
        item.body,
        item.priority,
        item.actionType,
        item.actionLabelKey,
        JSON.stringify({ bookingId: input.bookingId, stationCode: input.originCode }),
        JSON.stringify({
          bookingRef: input.bookingRef,
          trainRunId: input.trainRunId,
          trainNumber: input.trainNumber,
          originCode: input.originCode,
          destCode: input.destCode,
          platform: input.assignedPlatform,
          gate: input.boardingGate,
        }),
      ]
    );
  }
}

export async function cancelBookingRemindersInTx(
  client: PoolClient,
  bookingId: string
): Promise<void> {
  await client.query(
    `UPDATE scheduled_notifications
     SET status = 'CANCELLED',
         updated_at = NOW()
     WHERE booking_id = $1 AND status = 'PENDING'`,
    [bookingId]
  );
}

interface DueScheduledRow {
  id: string;
  user_id: string;
  booking_id: string;
  train_id: number | null;
  train_run_id: number | null;
  event_type: string;
  dedupe_key: string;
  title: string;
  body: string;
  priority: 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';
  template_key: string | null;
  metadata: Record<string, unknown> | null;
  action_type: string | null;
  action_label_key: string | null;
  action_params: Record<string, string | number | boolean | null> | null;
  journey_state: string;
}

export class ScheduledNotificationsService {
  private timer: NodeJS.Timeout | null = null;
  private processing: Promise<number> | null = null;

  start(pollIntervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processDueScheduledNotifications().catch((err) => {
        console.warn('[ScheduledNotifications] Poll error:', (err as Error).message);
      });
    }, pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async processDueScheduledNotifications(limit = 25): Promise<number> {
    if (this.processing) return this.processing;
    this.processing = this.runDueBatch(limit).finally(() => {
      this.processing = null;
    });
    return this.processing;
  }

  private async runDueBatch(limit: number): Promise<number> {
    return withTransaction(async (client) => {
      const due = await client.query<DueScheduledRow>(
        `SELECT sn.id, sn.user_id, sn.booking_id, sn.train_id, sn.train_run_id,
                sn.event_type, sn.dedupe_key, sn.title, sn.body, sn.priority,
                sn.template_key, sn.metadata, sn.action_type, sn.action_label_key,
                sn.action_params, b.journey_state
         FROM scheduled_notifications sn
         JOIN bookings b ON b.id = sn.booking_id
         WHERE sn.status = 'PENDING'
           AND sn.scheduled_for <= NOW()
         ORDER BY sn.scheduled_for ASC
         FOR UPDATE OF sn SKIP LOCKED
         LIMIT $1`,
        [limit]
      );

      let dispatched = 0;
      for (const row of due.rows) {
        if (row.journey_state === 'CANCELLED' || row.journey_state === 'COMPLETED') {
          await client.query(
            `UPDATE scheduled_notifications
             SET status = 'CANCELLED', updated_at = NOW()
             WHERE id = $1`,
            [row.id]
          );
          continue;
        }

        await createNotification(
          {
            userId: row.user_id,
            bookingId: row.booking_id,
            trainId: row.train_id,
            trainRunId: row.train_run_id,
            eventType: row.event_type,
            priority: row.priority,
            title: row.title,
            body: row.body,
            templateKey: row.template_key,
            metadata: row.metadata ?? {},
            action: row.action_type
              ? {
                  type: row.action_type as NonNullable<
                    Parameters<typeof createNotification>[0]['action']
                  >['type'],
                  labelKey: row.action_label_key ?? 'action.view_details',
                  params: row.action_params ?? {},
                }
              : null,
            dedupeKey: row.dedupe_key,
          },
          client
        );

        await client.query(
          `UPDATE scheduled_notifications
           SET status = 'DISPATCHED',
               dispatched_at = NOW(),
               attempts = attempts + 1,
               updated_at = NOW()
           WHERE id = $1`,
          [row.id]
        );
        dispatched += 1;
      }

      return dispatched;
    });
  }
}

export const scheduledNotificationsService = new ScheduledNotificationsService();
