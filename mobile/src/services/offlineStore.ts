import type { TFunction } from 'i18next';
import { formatLocaleTime } from '../i18n/localeFormat';
import type {
  JourneyOrchestrationSnapshot,
  JourneyRecoveryOfferDto,
  PassengerCheckpoint,
  StationNavigationRouteResponse,
  StationNavEdgeDto,
  StationNavNodeDto,
} from '@pravaha/contracts';
import type {
  AccessibilityPrefs,
  AppNotification,
  BookingDetail,
  LanguageCode,
  NotificationPrefs,
  SimulationStateSnapshot,
  Station,
} from '../types/models';

export interface StorageBackend {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  getAllKeys?(): Promise<readonly string[]>;
  multiRemove?(keys: readonly string[]): Promise<void>;
}

export type SafeOfflineMutationType =
  | 'MARK_NOTIFICATION_READ'
  | 'MARK_ALL_NOTIFICATIONS_READ'
  | 'UPDATE_CHECKPOINT'
  | 'ACKNOWLEDGE_RECOMMENDATION'
  | 'UPDATE_PREFERENCES'
  | 'REQUEST_ASSISTANCE';

export type UnsafeOfflineOperationType =
  | 'CONFIRM_BOOKING'
  | 'PAYMENT'
  | 'AUTHORITATIVE_GATE_VALIDATION'
  | 'LOCK_SEATS';

export interface OfflineQueuedMutation {
  id: string;
  idempotencyKey: string;
  type: SafeOfflineMutationType;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface CachedStationGraph {
  stationCode: string;
  stationName: string;
  isUnderground: boolean;
  isIllustrativeLayout: boolean;
  nodes: StationNavNodeDto[];
  edges: StationNavEdgeDto[];
  cachedAt: string;
}

export interface SyncMetadata {
  lastSyncedAt: string | null;
  lastEventSeq: number;
  telemetrySource: string;
  isIllustrative: boolean;
}

export class OfflineUnsafeOperationError extends Error {
  public readonly code = 'OFFLINE_OPERATION_FORBIDDEN';
  constructor(operation: string) {
    super(
      `Operation "${operation}" requires live authoritative server verification and cannot run offline.`
    );
    this.name = 'OfflineUnsafeOperationError';
  }
}

const PREFIX = 'pravaha_offline_v1';
const DEFAULT_STALE_THRESHOLD_MS = 2 * 60 * 1000;

function userKey(userId: string, bucket: string): string {
  return `${PREFIX}:user:${userId}:${bucket}`;
}

function sharedKey(bucket: string): string {
  return `${PREFIX}:shared:${bucket}`;
}

function generateIdempotencyKey(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `off_${Date.now().toString(36)}_${rand}`;
}

export class OfflineStore {
  constructor(
    private readonly storage: StorageBackend,
    private readonly secureStorage?: StorageBackend
  ) {}

  assertOnlineSafeAction(operation: string): asserts operation is SafeOfflineMutationType {
    const allowed: readonly string[] = [
      'MARK_NOTIFICATION_READ',
      'MARK_ALL_NOTIFICATIONS_READ',
      'UPDATE_CHECKPOINT',
      'ACKNOWLEDGE_RECOMMENDATION',
      'UPDATE_PREFERENCES',
      'REQUEST_ASSISTANCE',
    ];
    if (!allowed.includes(operation)) {
      throw new OfflineUnsafeOperationError(operation);
    }
  }

  async saveStations(stations: Station[]): Promise<void> {
    await this.storage.setItem(
      sharedKey('stations'),
      JSON.stringify({ stations, cachedAt: new Date().toISOString() })
    );
  }

  async loadStations(): Promise<{ stations: Station[]; cachedAt: string } | null> {
    const raw = await this.storage.getItem(sharedKey('stations'));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async saveStationGraph(graph: CachedStationGraph): Promise<void> {
    await this.storage.setItem(sharedKey(`nav_graph_${graph.stationCode}`), JSON.stringify(graph));
  }

  async loadStationGraph(stationCode: string): Promise<CachedStationGraph | null> {
    const raw = await this.storage.getItem(sharedKey(`nav_graph_${stationCode.toUpperCase()}`));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async saveLastNavigationRoute(
    userId: string,
    stationCode: string,
    route: StationNavigationRouteResponse
  ): Promise<void> {
    await this.storage.setItem(
      userKey(userId, `nav_route_${stationCode.toUpperCase()}`),
      JSON.stringify(route)
    );
  }

  async loadLastNavigationRoute(
    userId: string,
    stationCode: string
  ): Promise<StationNavigationRouteResponse | null> {
    const raw = await this.storage.getItem(
      userKey(userId, `nav_route_${stationCode.toUpperCase()}`)
    );
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async saveBookings(userId: string, bookings: BookingDetail[]): Promise<void> {
    if (!this.secureStorage) {
      await this.storage.setItem(userKey(userId, 'bookings'), JSON.stringify(bookings));
      return;
    }

    const sanitized: BookingDetail[] = [];
    const ticketIds: string[] = [];

    for (const b of bookings) {
      if (b.ticket?.qrPayload && b.ticket?.qrSignature) {
        const secKey = `pravaha_qr_${userId}_${b.id}`;
        await this.secureStorage.setItem(
          secKey,
          JSON.stringify({
            qrPayload: b.ticket.qrPayload,
            qrSignature: b.ticket.qrSignature,
          })
        );
        ticketIds.push(b.id);
        sanitized.push({
          ...b,
          ticket: {
            ...b.ticket,
            qrPayload: '[SECURED_OFFLINE]',
            qrSignature: '[SECURED_OFFLINE]',
          },
        });
      } else {
        sanitized.push(b);
      }
    }

    await this.storage.setItem(userKey(userId, 'qr_index'), JSON.stringify(ticketIds));
    await this.storage.setItem(userKey(userId, 'bookings'), JSON.stringify(sanitized));
  }

  async loadBookings(userId: string): Promise<BookingDetail[]> {
    const raw = await this.storage.getItem(userKey(userId, 'bookings'));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const list = parsed as BookingDetail[];
      if (!this.secureStorage) return list;

      return await Promise.all(
        list.map(async (b) => {
          if (b.ticket && b.ticket.qrPayload === '[SECURED_OFFLINE]') {
            const secRaw = await this.secureStorage!.getItem(`pravaha_qr_${userId}_${b.id}`);
            if (secRaw) {
              try {
                const creds = JSON.parse(secRaw) as {
                  qrPayload?: string;
                  qrSignature?: string;
                };
                if (creds.qrPayload && creds.qrSignature) {
                  return {
                    ...b,
                    ticket: {
                      ...b.ticket,
                      qrPayload: creds.qrPayload,
                      qrSignature: creds.qrSignature,
                    },
                  };
                }
              } catch {
                // fallback
              }
            }
          }
          return b;
        })
      );
    } catch {
      return [];
    }
  }

  async saveNotifications(
    userId: string,
    notifications: AppNotification[],
    unreadCount: number
  ): Promise<void> {
    await this.storage.setItem(
      userKey(userId, 'notifications'),
      JSON.stringify({ notifications, unreadCount })
    );
  }

  async loadNotifications(
    userId: string
  ): Promise<{ notifications: AppNotification[]; unreadCount: number }> {
    const raw = await this.storage.getItem(userKey(userId, 'notifications'));
    if (!raw) return { notifications: [], unreadCount: 0 };
    try {
      const parsed = JSON.parse(raw);
      return {
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        unreadCount: Number(parsed.unreadCount ?? 0),
      };
    } catch {
      return { notifications: [], unreadCount: 0 };
    }
  }

  async saveSimulations(
    userId: string,
    sims: Record<number, SimulationStateSnapshot>
  ): Promise<void> {
    await this.storage.setItem(userKey(userId, 'simulations'), JSON.stringify(sims));
  }

  async loadSimulations(userId: string): Promise<Record<number, SimulationStateSnapshot>> {
    const raw = await this.storage.getItem(userKey(userId, 'simulations'));
    if (!raw) return {};
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      return {};
    }
  }

  async saveOrchestrationSnapshot(
    userId: string,
    bookingId: string,
    snapshot: JourneyOrchestrationSnapshot
  ): Promise<void> {
    const all = await this.loadAllOrchestrations(userId);
    all[bookingId] = snapshot;
    await this.storage.setItem(userKey(userId, 'orchestrations'), JSON.stringify(all));
  }

  async loadAllOrchestrations(
    userId: string
  ): Promise<Record<string, JourneyOrchestrationSnapshot>> {
    const raw = await this.storage.getItem(userKey(userId, 'orchestrations'));
    if (!raw) return {};
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      return {};
    }
  }

  async saveRecoveryOffers(
    userId: string,
    bookingId: string,
    offers: JourneyRecoveryOfferDto[]
  ): Promise<void> {
    const all = await this.loadAllRecoveryOffers(userId);
    all[bookingId] = offers;
    await this.storage.setItem(userKey(userId, 'recovery_offers'), JSON.stringify(all));
  }

  async loadAllRecoveryOffers(
    userId: string
  ): Promise<Record<string, JourneyRecoveryOfferDto[]>> {
    const raw = await this.storage.getItem(userKey(userId, 'recovery_offers'));
    if (!raw) return {};
    try {
      return JSON.parse(raw) ?? {};
    } catch {
      return {};
    }
  }

  async updateSyncMetadata(userId: string, patch: Partial<SyncMetadata>): Promise<SyncMetadata> {
    const existing = await this.loadSyncMetadata(userId);
    const next: SyncMetadata = {
      lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : existing.lastSyncedAt,
      lastEventSeq:
        patch.lastEventSeq !== undefined
          ? Math.max(existing.lastEventSeq, patch.lastEventSeq)
          : existing.lastEventSeq,
      telemetrySource: patch.telemetrySource ?? existing.telemetrySource,
      isIllustrative: patch.isIllustrative ?? existing.isIllustrative,
    };
    await this.storage.setItem(userKey(userId, 'sync_meta'), JSON.stringify(next));
    return next;
  }

  async loadSyncMetadata(userId: string): Promise<SyncMetadata> {
    const raw = await this.storage.getItem(userKey(userId, 'sync_meta'));
    if (!raw) {
      return {
        lastSyncedAt: null,
        lastEventSeq: 0,
        telemetrySource: 'VIRTUAL_ENGINE',
        isIllustrative: true,
      };
    }
    try {
      return JSON.parse(raw);
    } catch {
      return {
        lastSyncedAt: null,
        lastEventSeq: 0,
        telemetrySource: 'VIRTUAL_ENGINE',
        isIllustrative: true,
      };
    }
  }

  async loadMutationQueue(userId: string): Promise<OfflineQueuedMutation[]> {
    const raw = await this.storage.getItem(userKey(userId, 'mutation_queue'));
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async enqueueSafeMutation(
    userId: string,
    type: SafeOfflineMutationType | string,
    payload: Record<string, unknown>
  ): Promise<OfflineQueuedMutation[]> {
    this.assertOnlineSafeAction(type);
    const queue = await this.loadMutationQueue(userId);

    // Deduplicate identical pending safe mutations cleanly
    const sig = `${type}:${JSON.stringify(payload)}`;
    const filtered = queue.filter((q) => `${q.type}:${JSON.stringify(q.payload)}` !== sig);
    const key = generateIdempotencyKey();
    const nextItem: OfflineQueuedMutation = {
      id: key,
      idempotencyKey: key,
      type,
      payload,
      createdAt: new Date().toISOString(),
    };
    const nextQueue = [...filtered, nextItem];
    await this.storage.setItem(userKey(userId, 'mutation_queue'), JSON.stringify(nextQueue));
    return nextQueue;
  }

  async flushMutationQueue(
    userId: string,
    executor: {
      markNotificationRead: (notificationId: string) => Promise<void>;
      markAllNotificationsRead: () => Promise<void>;
      updateCheckpoint: (
        bookingId: string,
        checkpoint: PassengerCheckpoint,
        idempotencyKey: string,
        clientUpdatedAt: string
      ) => Promise<void>;
      acknowledgeRecommendation: (recommendationId: string, idempotencyKey: string) => Promise<void>;
      updatePreferences: (payload: {
        preferredLanguage?: LanguageCode;
        notificationPrefs?: Partial<NotificationPrefs>;
        accessibilityPrefs?: Partial<AccessibilityPrefs>;
        clientUpdatedAt?: string;
      }) => Promise<void>;
      requestAssistance: (bookingId: string, note: string, idempotencyKey: string) => Promise<void>;
    }
  ): Promise<{ flushedCount: number; remainingQueue: OfflineQueuedMutation[] }> {
    const queue = await this.loadMutationQueue(userId);
    if (queue.length === 0) return { flushedCount: 0, remainingQueue: [] };

    let flushed = 0;
    const remaining: OfflineQueuedMutation[] = [];

    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      try {
        switch (item.type) {
          case 'MARK_NOTIFICATION_READ':
            await executor.markNotificationRead(String(item.payload.notificationId));
            break;
          case 'MARK_ALL_NOTIFICATIONS_READ':
            await executor.markAllNotificationsRead();
            break;
          case 'UPDATE_CHECKPOINT':
            await executor.updateCheckpoint(
              String(item.payload.bookingId),
              item.payload.checkpoint as PassengerCheckpoint,
              item.idempotencyKey,
              item.createdAt
            );
            break;
          case 'ACKNOWLEDGE_RECOMMENDATION':
            await executor.acknowledgeRecommendation(
              String(item.payload.recommendationId),
              item.idempotencyKey
            );
            break;
          case 'UPDATE_PREFERENCES':
            await executor.updatePreferences({
              ...(item.payload as Record<string, unknown>),
              clientUpdatedAt: item.createdAt,
            } as never);
            break;
          case 'REQUEST_ASSISTANCE':
            await executor.requestAssistance(
              String(item.payload.bookingId),
              String(item.payload.note || ''),
              item.idempotencyKey
            );
            break;
        }
        flushed += 1;
      } catch (err) {
        // Stop on network outage; drop client-side invalid 4xx actions so queue never jams permanently
        const status = (err as { status?: number })?.status;
        if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
          continue;
        }
        remaining.push(...queue.slice(i));
        break;
      }
    }

    await this.storage.setItem(userKey(userId, 'mutation_queue'), JSON.stringify(remaining));
    return { flushedCount: flushed, remainingQueue: remaining };
  }

  async clearUserCache(userId: string): Promise<void> {
    if (this.secureStorage) {
      const idxRaw = await this.storage.getItem(userKey(userId, 'qr_index'));
      if (idxRaw) {
        try {
          const bookingIds = JSON.parse(idxRaw) as string[];
          for (const bId of bookingIds) {
            await this.secureStorage.removeItem(`pravaha_qr_${userId}_${bId}`);
          }
        } catch {
          // ignore
        }
      }
      await this.storage.removeItem(userKey(userId, 'qr_index'));
    }
    const buckets = [
      'bookings',
      'notifications',
      'simulations',
      'orchestrations',
      'recovery_offers',
      'sync_meta',
      'mutation_queue',
      'qr_index',
    ];
    for (const b of buckets) {
      await this.storage.removeItem(userKey(userId, b));
    }
    if (this.storage.getAllKeys) {
      const allKeys = await this.storage.getAllKeys();
      const matching = allKeys.filter((k) => k.startsWith(`${PREFIX}:user:${userId}:`));
      if (matching.length > 0) {
        if (this.storage.multiRemove) {
          await this.storage.multiRemove(matching);
        } else {
          for (const k of matching) await this.storage.removeItem(k);
        }
      }
    }
  }

  async clearOtherUserCaches(activeUserId: string): Promise<void> {
    if (!this.storage.getAllKeys) return;
    const allKeys = await this.storage.getAllKeys();
    const otherUserKeys = allKeys.filter(
      (k) => k.startsWith(`${PREFIX}:user:`) && !k.startsWith(`${PREFIX}:user:${activeUserId}:`)
    );
    if (this.secureStorage) {
      const otherQrIndexKeys = otherUserKeys.filter((k) => k.endsWith(':qr_index'));
      for (const idxKey of otherQrIndexKeys) {
        const uid = idxKey.split(':')[2];
        const raw = await this.storage.getItem(idxKey);
        if (raw && uid) {
          try {
            const ids = JSON.parse(raw) as string[];
            for (const bId of ids) {
              await this.secureStorage.removeItem(`pravaha_qr_${uid}_${bId}`);
            }
          } catch {
            // ignore
          }
        }
      }
    }
    if (otherUserKeys.length > 0) {
      if (this.storage.multiRemove) {
        await this.storage.multiRemove(otherUserKeys);
      } else {
        for (const k of otherUserKeys) await this.storage.removeItem(k);
      }
    }
  }
}

export function evaluateDataFreshness(
  lastSyncedAt: string | null,
  isConnected: boolean,
  nowMs = Date.now(),
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS
): {
  isOffline: boolean;
  isStale: boolean;
  ageSeconds: number | null;
  statusLabel: string;
} {
  if (!lastSyncedAt) {
    return {
      isOffline: !isConnected,
      isStale: true,
      ageSeconds: null,
      statusLabel: isConnected ? 'Syncing live status...' : 'Offline — no cached snapshot',
    };
  }
  const syncMs = new Date(lastSyncedAt).getTime();
  const ageSeconds = Math.max(0, Math.round((nowMs - syncMs) / 1000));
  const timeText = new Date(syncMs).toTimeString().slice(0, 5);

  if (!isConnected) {
    return {
      isOffline: true,
      isStale: true,
      ageSeconds,
      statusLabel: `Offline — cached at ${timeText}`,
    };
  }

  const isStale = nowMs - syncMs > staleThresholdMs;
  return {
    isOffline: false,
    isStale,
    ageSeconds,
    statusLabel: isStale ? `Delayed sync — last live ${timeText}` : `Live synced ${timeText}`,
  };
}

export function formatDataFreshnessLabel(
  lastSyncedAt: string | null,
  isConnected: boolean,
  lang: LanguageCode,
  t: TFunction,
  nowMs = Date.now(),
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS
): string {
  const base = evaluateDataFreshness(lastSyncedAt, isConnected, nowMs, staleThresholdMs);
  if (!lastSyncedAt) {
    return isConnected ? t('freshness.syncing') : t('freshness.offlineNoCache');
  }
  const timeText = formatLocaleTime(lastSyncedAt, lang);
  if (!isConnected) {
    return t('freshness.offlineCachedAt', { time: timeText });
  }
  return base.isStale
    ? t('freshness.delayedSync', { time: timeText })
    : t('freshness.liveSynced', { time: timeText });
}
