import { UserRole } from '@pravaha/contracts';
import crypto from 'node:crypto';
import { PoolClient, Client } from 'pg';
import { env } from '../config/env';
import { createPgClientConfig, pool, query, registerPostCommitHook } from '../db/pool';
import { DispatchedDomainEvent, domainEventBus } from './domainEventBus';
import { emitOutboxEnvelope } from './socketServer';

export interface EnqueueOutboxInput {
  eventId?: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  targetRooms: string[];
  payload: Record<string, unknown>;
  maxAttempts?: number;
}

interface OutboxRow {
  id: string;
  event_id: string;
  dispatch_seq: string | null;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  target_rooms: string[];
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  max_attempts: number;
  created_at: Date;
}

export const OUTBOX_NOTIFY_CHANNEL = 'domain_outbox_channel';

export type PostCommitBroadcastObserver = (item: {
  rooms: string[];
  envelope: Record<string, unknown> & { eventType: string };
}) => void | Promise<void>;

const postCommitObservers = new Set<PostCommitBroadcastObserver>();

export function registerPostCommitBroadcastObserver(observer: PostCommitBroadcastObserver): void {
  postCommitObservers.add(observer);
}

/** Computes bounded exponential backoff delay in milliseconds (1s, 2s, 4s, ..., capped at 60s). */
export function computeOutboxBackoffMs(attemptsAfterFailure: number): number {
  const exp = Math.max(0, attemptsAfterFailure - 1);
  return Math.min(60_000, 1000 * Math.pow(2, exp));
}

/**
 * Enqueues a durable domain event inside an active PostgreSQL transaction.
 * Events are NEVER dispatched until the enclosing transaction commits cleanly.
 */
export async function enqueueOutboxEvent(
  client: PoolClient,
  input: EnqueueOutboxInput
): Promise<{ id: number; eventId: string }> {
  const eventId = input.eventId || crypto.randomUUID();
  const res = await client.query<{ id: string; event_id: string }>(
    `INSERT INTO domain_outbox_events (
      event_id, aggregate_type, aggregate_id, event_type, target_rooms, payload, max_attempts
     ) VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
     RETURNING id, event_id`,
    [
      eventId,
      input.aggregateType,
      input.aggregateId,
      input.eventType,
      JSON.stringify(input.targetRooms),
      JSON.stringify(input.payload),
      input.maxAttempts ?? 5,
    ]
  );

  const row = res.rows[0];
  await client.query(`SELECT pg_notify($1, $2)`, [OUTBOX_NOTIFY_CHANNEL, row.id]);

  registerPostCommitHook(client, async () => {
    if (outboxDispatcher.isAutoFlushEnabled()) {
      await outboxDispatcher.drainPending();
    }
  });

  return { id: parseInt(row.id, 10), eventId: row.event_id };
}

/**
 * Claims pending/due-failed outbox records using `FOR UPDATE SKIP LOCKED`, invokes idempotent
 * DomainEventBus subscribers, emits to authorized Socket.IO rooms strictly post-commit, and handles retries.
 */
export class OutboxDispatcher {
  private pollTimer: NodeJS.Timeout | null = null;
  private listenClient: Client | null = null;
  private draining: Promise<number> | null = null;
  private autoFlushEnabled = true;
  private metrics = {
    dispatchedCount: 0,
    failedAttempts: 0,
    deadLetterCount: 0,
    duplicateSkips: 0,
  };

  isAutoFlushEnabled(): boolean {
    return this.autoFlushEnabled;
  }

  /** Used in failure/restart integration tests to pause automatic post-commit draining cleanly. */
  setAutoFlushEnabled(enabled: boolean): void {
    this.autoFlushEnabled = enabled;
  }

  getMetrics() {
    return { ...this.metrics };
  }

  async start(pollIntervalMs = 1000): Promise<void> {
    if (!this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (this.autoFlushEnabled) {
          void this.drainPending().catch((err) => {
            console.error('[Outbox] Poll drain error:', (err as Error).message);
          });
        }
      }, pollIntervalMs);
    }

    if (!this.listenClient && env.databaseUrl) {
      try {
        const client = new Client(createPgClientConfig(env.databaseUrl));
        await client.connect();
        await client.query(`LISTEN ${OUTBOX_NOTIFY_CHANNEL}`);
        client.on('notification', () => {
          if (this.autoFlushEnabled) {
            void this.drainPending().catch(() => {
              // handled by poll retry loop
            });
          }
        });
        client.on('error', () => {
          this.listenClient = null;
        });
        this.listenClient = client;
      } catch (err) {
        console.warn('[Outbox] LISTEN connection skipped (falling back to poll):', (err as Error).message);
      }
    }
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.listenClient) {
      const c = this.listenClient;
      this.listenClient = null;
      try {
        await c.end();
      } catch {
        // ignore close error
      }
    }
  }

  async drainPending(batchSize = 50): Promise<number> {
    if (this.draining) {
      return this.draining;
    }
    this.draining = this.executeDrainLoop(batchSize).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async executeDrainLoop(batchSize: number): Promise<number> {
    let totalDispatched = 0;
    while (true) {
      const processedInBatch = await this.dispatchBatch(batchSize);
      totalDispatched += processedInBatch;
      if (processedInBatch < batchSize) break;
    }
    return totalDispatched;
  }

  async dispatchBatch(limit = 50, ignoreNextAttemptForTest = false): Promise<number> {
    const client = await pool.connect();
    const postCommitBroadcasts: Array<{ rooms: string[]; envelope: Record<string, unknown> & { eventType: string } }> = [];
    let processedCount = 0;

    try {
      await client.query('BEGIN');
      const dueRes = await client.query<OutboxRow>(
        `SELECT id, event_id, aggregate_type, aggregate_id, event_type,
                target_rooms, payload, status, attempts, max_attempts, created_at
         FROM domain_outbox_events
         WHERE (status = 'PENDING' OR status = 'FAILED')
           ${ignoreNextAttemptForTest ? '' : 'AND next_attempt_at <= NOW()'}
         ORDER BY id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT $1`,
        [limit]
      );

      for (const row of dueRes.rows) {
        const domainEvent: DispatchedDomainEvent = {
          eventId: row.event_id,
          eventSeq: parseInt(row.id, 10),
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          eventType: row.event_type,
          targetRooms: Array.isArray(row.target_rooms) ? row.target_rooms : [],
          payload: row.payload ?? {},
          createdAt: new Date(row.created_at).toISOString(),
        };

        try {
          const matchedSubs = domainEventBus.getSubscribersForEvent(domainEvent.eventType).length;
          const ranSubs = await domainEventBus.dispatchToConsumersIdempotently(domainEvent, client);
          if (matchedSubs > ranSubs) {
            this.metrics.duplicateSkips += matchedSubs - ranSubs;
          }

          await client.query(
            `UPDATE domain_outbox_events
             SET status = 'DISPATCHED',
                 dispatch_seq = nextval('domain_outbox_dispatch_seq'),
                 dispatched_at = NOW(),
                 last_error = NULL
             WHERE id = $1
             RETURNING dispatch_seq`,
            [row.id]
          ).then((seqRes) => {
            domainEvent.eventSeq = parseInt(seqRes.rows[0].dispatch_seq, 10);
          });

          const envelope = domainEventBus.toRealtimeEnvelope(domainEvent);
          postCommitBroadcasts.push({
            rooms: domainEvent.targetRooms,
            envelope: envelope as unknown as Record<string, unknown> & { eventType: string },
          });

          this.metrics.dispatchedCount += 1;
          processedCount += 1;
        } catch (err) {
          const nextAttempts = row.attempts + 1;
          const dead = nextAttempts >= row.max_attempts;
          const backoffMs = computeOutboxBackoffMs(nextAttempts);
          const errMsg = (err as Error).message?.slice(0, 400) || 'Outbox dispatch failure';

          await client.query(
            `UPDATE domain_outbox_events
             SET status = $2,
                 attempts = $3,
                 last_error = $4,
                 next_attempt_at = NOW() + ($5 || ' milliseconds')::interval
             WHERE id = $1`,
            [row.id, dead ? 'DEAD_LETTER' : 'FAILED', nextAttempts, errMsg, String(backoffMs)]
          );

          this.metrics.failedAttempts += 1;
          if (dead) this.metrics.deadLetterCount += 1;
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    for (const item of postCommitBroadcasts) {
      emitOutboxEnvelope(item.rooms, item.envelope);
      for (const observer of postCommitObservers) {
        try {
          await observer(item);
        } catch (err) {
          console.warn('[Outbox] Post-commit observer error:', (err as Error).message);
        }
      }
    }

    return processedCount;
  }
}

export const outboxDispatcher = new OutboxDispatcher();

/**
 * Returns missed domain events cleanly authorized for the authenticated Socket/HTTP caller.
 * Operations admins may receive `operations` room events; passengers receive only their `user:<id>`
 * and explicitly subscribed/public run/schedule events — never another passenger's events.
 */
export async function queryAuthorizedReplayEvents(params: {
  userId: string;
  role: UserRole;
  afterSeq: number;
  scheduleId?: number;
  trainRunId?: number;
  limit?: number;
}) {
  const limit = Math.min(100, Math.max(1, params.limit ?? 50));
  const allowedRooms: string[] = [`user:${params.userId}`];
  if (params.role === 'OPERATIONS_ADMIN') {
    allowedRooms.push('operations');
  }
  if (params.scheduleId) {
    allowedRooms.push(`schedule:${params.scheduleId}`);
  }
  if (params.trainRunId) {
    allowedRooms.push(`run:${params.trainRunId}`);
  }

  const res = await query<OutboxRow>(
    `SELECT id, event_id, dispatch_seq, aggregate_type, aggregate_id, event_type,
            target_rooms, payload, status, attempts, max_attempts, created_at
     FROM domain_outbox_events
     WHERE status = 'DISPATCHED'
       AND dispatch_seq > $1
       AND target_rooms ?| $2::text[]
     ORDER BY dispatch_seq ASC
     LIMIT $3`,
    [params.afterSeq, allowedRooms, limit]
  );

  const latestRes = await query<{ max_seq: string | null }>(
    `SELECT MAX(dispatch_seq) as max_seq
     FROM domain_outbox_events
     WHERE status = 'DISPATCHED' AND target_rooms ?| $1::text[]`,
    [allowedRooms]
  );
  const maxSeq = latestRes.rows[0]?.max_seq ? parseInt(latestRes.rows[0].max_seq, 10) : params.afterSeq;
  const latestSeq = Math.max(params.afterSeq, maxSeq);

  return {
    latestSeq,
    events: res.rows.map((row) =>
      domainEventBus.toRealtimeEnvelope({
        eventId: row.event_id,
        eventSeq: row.dispatch_seq ? parseInt(row.dispatch_seq, 10) : parseInt(row.id, 10),
        aggregateType: row.aggregate_type,
        aggregateId: row.aggregate_id,
        eventType: row.event_type,
        targetRooms: row.target_rooms,
        payload: row.payload,
        createdAt: new Date(row.created_at).toISOString(),
      })
    ),
  };
}
