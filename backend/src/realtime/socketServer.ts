import { DomainEventType, REALTIME_EVENT_CHANNEL, SimulationClockDto } from '@pravaha/contracts';
import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { env } from '../config/env';
import { AuthPayload, verifyRequestAuthToken } from '../middleware/auth';

let io: SocketIOServer | null = null;
let lastRealtimeSeq = Date.now();

export function nextRealtimeSeq(): number {
  lastRealtimeSeq = Math.max(lastRealtimeSeq + 1, Date.now());
  return lastRealtimeSeq;
}

export function getCurrentRealtimeSeq(): number {
  return lastRealtimeSeq;
}

function extractHandshakeToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    return authToken.trim().replace(/^Bearer\s+/i, '');
  }
  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return null;
}

function parsePositiveIntId(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function initSocketServer(httpServer: HttpServer): SocketIOServer {
  io = new SocketIOServer(httpServer, {
    cors: {
      origin: env.corsOrigin,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    },
    transports: ['websocket', 'polling'],
    perMessageDeflate: {
      threshold: 1024,
    },
  });

  // Enforce authenticated JWT (Clerk session JWT or PRAVAHA Guest/Ops HS256 JWT) on Socket.IO
  io.use((socket, next) => {
    const token = extractHandshakeToken(socket);
    if (!token) {
      next(new Error('UNAUTHORIZED: Authentication token required'));
      return;
    }
    void verifyRequestAuthToken(token)
      .then((user) => {
        socket.data.user = user;
        next();
      })
      .catch(() => {
        next(new Error('UNAUTHORIZED: Invalid or expired token'));
      });
  });

  io.on('connection', (socket: Socket) => {
    const user = socket.data.user as AuthPayload;
    // Join user & operations rooms strictly from verified JWT claims (never handshake query)
    socket.join(`user:${user.userId}`);
    socket.join('clock:LIVE');
    socket.join('clock:SANDBOX');
    if (user.role === 'OPERATIONS_ADMIN') {
      socket.join('operations');
    }

    const initialScheduleId = parsePositiveIntId(socket.handshake.query?.scheduleId);
    if (initialScheduleId !== null) {
      socket.join(`schedule:${initialScheduleId}`);
    }

    const initialRunId = parsePositiveIntId(socket.handshake.query?.trainRunId);
    if (initialRunId !== null) {
      socket.join(`run:${initialRunId}`);
    }

    socket.on('subscribe:schedule', (id: number | string) => {
      const scheduleId = parsePositiveIntId(id);
      if (scheduleId !== null) {
        socket.join(`schedule:${scheduleId}`);
      }
    });

    socket.on('unsubscribe:schedule', (id: number | string) => {
      const scheduleId = parsePositiveIntId(id);
      if (scheduleId !== null) {
        socket.leave(`schedule:${scheduleId}`);
      }
    });

    socket.on('subscribe:run', (id: number | string) => {
      const runId = parsePositiveIntId(id);
      if (runId !== null) {
        socket.join(`run:${runId}`);
      }
    });

    socket.on('unsubscribe:run', (id: number | string) => {
      const runId = parsePositiveIntId(id);
      if (runId !== null) {
        socket.leave(`run:${runId}`);
      }
    });
  });

  return io;
}

export function getSocketServer(): SocketIOServer | null {
  return io;
}

/** Broadcasts authoritative centralized clock state transitions to Web Ops and passenger sockets. */
export function emitClockUpdate(clock: SimulationClockDto): void {
  if (!io) return;
  const envelope = {
    eventType: 'SIMULATION_CLOCK_UPDATED',
    runDate: clock.activeRunDate,
    runMode: clock.environment,
    timestamp: new Date().toISOString(),
    payload: {
      clock,
    },
  };
  const target = io.to('operations').to(`clock:${clock.environment}`);
  target.emit('SIMULATION_CLOCK_UPDATED', envelope);
  target.emit(REALTIME_EVENT_CHANNEL, envelope);
}

/** Broadcasts a domain event envelope strictly post-commit to authorized target Socket.IO rooms. */
export function emitOutboxEnvelope(
  targetRooms: string[],
  envelope: Record<string, unknown> & { eventType: string }
): void {
  if (!io || targetRooms.length === 0) return;
  const uniqueRooms = Array.from(new Set(targetRooms));
  let broadcaster = io.to(uniqueRooms[0]);
  for (let i = 1; i < uniqueRooms.length; i++) {
    broadcaster = broadcaster.to(uniqueRooms[i]);
  }
  broadcaster.emit(envelope.eventType, envelope);
  broadcaster.emit(REALTIME_EVENT_CHANNEL, envelope);
}

/** High-frequency ephemeral train telemetry channel (kept separate from durable business outbox). */
export function emitScheduleTelemetry(
  scheduleId: number,
  payload: Record<string, unknown>,
  trainRunId?: number
): void {
  if (!io) return;
  const rawSim =
    payload.simulation && typeof payload.simulation === 'object'
      ? (payload.simulation as Record<string, unknown>)
      : null;
  const seq =
    rawSim && typeof rawSim.eventSeq === 'number' ? rawSim.eventSeq : nextRealtimeSeq();
  const enrichedPayload = rawSim
    ? { ...payload, simulation: { ...rawSim, eventSeq: seq } }
    : payload;
  const envelope = {
    eventType: 'TRAIN_POSITION_UPDATED',
    scheduleId,
    ...(trainRunId !== undefined ? { trainRunId } : {}),
    ...(rawSim && typeof rawSim.runDate === 'string' ? { runDate: rawSim.runDate } : {}),
    ...(rawSim && typeof rawSim.runMode === 'string' ? { runMode: rawSim.runMode } : {}),
    timestamp: new Date().toISOString(),
    payload: enrichedPayload,
  };
  let target = io.to(`schedule:${scheduleId}`).to('operations');
  if (trainRunId !== undefined) {
    target = target.to(`run:${trainRunId}`);
  }
  target.emit('TRAIN_POSITION_UPDATED', envelope);
  target.emit(REALTIME_EVENT_CHANNEL, envelope);
}

/** Backward-compatible direct emitters used only after commit or explicitly for tests. */
export function emitScheduleEvent(
  scheduleId: number,
  eventType: DomainEventType | string,
  payload: Record<string, unknown>
): void {
  emitOutboxEnvelope([`schedule:${scheduleId}`, 'operations'], {
    eventType,
    scheduleId,
    timestamp: new Date().toISOString(),
    payload,
  });
}

/** Emits privileged booking/gate payloads strictly to verified OPERATIONS_ADMIN sockets. */
export function emitOperationsEvent(
  eventType: DomainEventType | string,
  payload: Record<string, unknown>,
  scheduleId?: number
): void {
  emitOutboxEnvelope(['operations'], {
    eventType,
    ...(scheduleId !== undefined ? { scheduleId } : {}),
    timestamp: new Date().toISOString(),
    payload,
  });
}

export function emitUserEvent(
  userId: string,
  eventType: DomainEventType | 'NOTIFICATION_CREATED' | 'BOOKING_UPDATED',
  payload: Record<string, unknown>
): void {
  emitOutboxEnvelope([`user:${userId}`], {
    eventType,
    userId,
    timestamp: new Date().toISOString(),
    payload,
  });
}
