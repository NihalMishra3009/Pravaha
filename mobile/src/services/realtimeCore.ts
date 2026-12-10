import { REALTIME_EVENT_CHANNEL, type RealtimeEventEnvelope } from '@pravaha/contracts';
import { io, Socket } from 'socket.io-client';

export type RealtimeEnvelope = RealtimeEventEnvelope;
export type RealtimeEventListener = (envelope: RealtimeEnvelope) => void;
export type RealtimeConnectionListener = (connected: boolean) => void;
export type RealtimeTokenProvider = (forceRefresh?: boolean) => Promise<string | null>;

export class RealtimeClientCore {
  private socket: Socket | null = null;
  private listeners = new Set<RealtimeEventListener>();
  private connectionListeners = new Set<RealtimeConnectionListener>();
  private subscribedSchedules = new Set<number>();
  private subscribedRuns = new Set<number>();
  private currentToken: string | null = null;
  private tokenProvider: RealtimeTokenProvider | null = null;
  private isConnected = false;
  private lastEventSeq = 0;

  constructor(private readonly getBaseUrl: () => string) {}

  setTokenProvider(provider: RealtimeTokenProvider | null) {
    this.tokenProvider = provider;
  }

  connect(token: string | null) {
    if (!token && !this.tokenProvider) {
      this.disconnect();
      return;
    }

    if (this.socket && this.currentToken === token) {
      return;
    }
    if (this.socket) {
      this.disconnect();
    }

    this.currentToken = token;
    this.socket = io(this.getBaseUrl(), {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 8000,
      auth: (cb) => {
        if (this.tokenProvider) {
          void this.tokenProvider(true)
            .then((fresh) => cb({ token: fresh ?? this.currentToken ?? '' }))
            .catch(() => cb({ token: this.currentToken ?? '' }));
          return;
        }
        cb({ token: this.currentToken ?? '' });
      },
    });

    this.socket.on('connect', () => {
      this.isConnected = true;
      this.connectionListeners.forEach((cb) => cb(true));
      this.subscribedSchedules.forEach((sid) => {
        this.socket?.emit('subscribe:schedule', sid);
      });
      this.subscribedRuns.forEach((rid) => {
        this.socket?.emit('subscribe:run', rid);
      });
    });

    this.socket.on('connect_error', () => {
      this.isConnected = false;
      this.connectionListeners.forEach((cb) => cb(false));
    });

    this.socket.on('disconnect', () => {
      this.isConnected = false;
      this.connectionListeners.forEach((cb) => cb(false));
    });

    this.socket.on(REALTIME_EVENT_CHANNEL, (envelope: RealtimeEnvelope) => {
      if (typeof envelope.eventSeq === 'number' && envelope.eventSeq > this.lastEventSeq) {
        this.lastEventSeq = envelope.eventSeq;
      }
      this.listeners.forEach((cb) => cb(envelope));
    });
  }

  disconnect() {
    this.currentToken = null;
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.isConnected = false;
    this.connectionListeners.forEach((cb) => cb(false));
  }

  subscribeSchedule(scheduleId: number) {
    const already = this.subscribedSchedules.has(scheduleId);
    this.subscribedSchedules.add(scheduleId);
    if (!already && this.socket?.connected) {
      this.socket.emit('subscribe:schedule', scheduleId);
    }
  }

  subscribeRun(trainRunId: number) {
    const already = this.subscribedRuns.has(trainRunId);
    this.subscribedRuns.add(trainRunId);
    if (!already && this.socket?.connected) {
      this.socket.emit('subscribe:run', trainRunId);
    }
  }

  unsubscribeSchedule(scheduleId: number) {
    this.subscribedSchedules.delete(scheduleId);
    if (this.socket?.connected) {
      this.socket.emit('unsubscribe:schedule', scheduleId);
    }
  }

  unsubscribeRun(trainRunId: number) {
    this.subscribedRuns.delete(trainRunId);
    if (this.socket?.connected) {
      this.socket.emit('unsubscribe:run', trainRunId);
    }
  }

  addEventListener(cb: RealtimeEventListener): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  addConnectionListener(cb: RealtimeConnectionListener): () => void {
    this.connectionListeners.add(cb);
    cb(this.isConnected);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  getLastEventSeq(): number {
    return this.lastEventSeq;
  }

  advanceEventSeq(seq: number) {
    if (seq > this.lastEventSeq) {
      this.lastEventSeq = seq;
    }
  }

  getConnected(): boolean {
    return this.isConnected;
  }
}
