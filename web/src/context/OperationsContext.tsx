import type { SimulationClockDto } from '@pravaha/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { opsApi } from '../services/apiClient';
import { opsRealtime, RealtimeEventEnvelope } from '../services/realtimeClient';
import { OperatorUser, Station } from '../types/operations';

const TOKEN_STORAGE_KEY = 'mahsr_ops_token';
export const PREF_TOAST_ALERTS_KEY = 'mahsr_ops_pref_toast_alerts';

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  variant: 'success' | 'info' | 'warning' | 'error';
}

interface OperationsContextValue {
  isHydrating: boolean;
  token: string | null;
  user: OperatorUser | null;
  accessDenied: boolean;
  stations: Station[];
  stationsLoading: boolean;
  stationsError: string | null;
  refetchStations: () => void;
  isWsConnected: boolean;
  lastUpdateAt: string | null;
  isStale: boolean;
  toasts: ToastMessage[];
  recentLiveEvents: RealtimeEventEnvelope[];
  pushToast: (toast: Omit<ToastMessage, 'id'>, options?: { force?: boolean }) => void;
  dismissToast: (id: string) => void;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => void;
}

const OperationsContext = createContext<OperationsContextValue | undefined>(undefined);

export const OperationsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [isHydrating, setIsHydrating] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<OperatorUser | null>(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [isWsConnected, setIsWsConnected] = useState(false);
  const [lastUpdateAt, setLastUpdateAt] = useState<string | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [recentLiveEvents, setRecentLiveEvents] = useState<RealtimeEventEnvelope[]>([]);

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>, options?: { force?: boolean }) => {
      if (!options?.force && toast.variant !== 'error') {
        try {
          if (localStorage.getItem(PREF_TOAST_ALERTS_KEY) === 'false') {
            return;
          }
        } catch {
          // ignore storage failure
        }
      }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const signOut = useCallback(() => {
    opsRealtime.disconnect();
    opsApi.setToken(null);
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setAccessDenied(false);
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    opsApi.setUnauthorizedHandler(() => {
      signOut();
      pushToast({
        title: 'Session Expired',
        description: 'Please sign in again with an Operations Control account.',
        variant: 'warning',
      });
    });
    return () => opsApi.setUnauthorizedHandler(null);
  }, [signOut, pushToast]);

  const stationsQuery = useQuery({
    queryKey: ['ops', 'stations'],
    queryFn: async () => {
      const res = await opsApi.getStations();
      return Array.isArray(res.stations) ? res.stations : [];
    },
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 5000),
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  const stations = stationsQuery.data ?? [];

  // Hydrate auth from persisted token on initial mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const saved = localStorage.getItem(TOKEN_STORAGE_KEY);
        if (saved) {
          opsApi.setToken(saved);
          try {
            const me = await opsApi.getMe();
            if (!active) return;
            setToken(saved);
            setUser(me.user);
            setAccessDenied(me.user.role !== 'OPERATIONS_ADMIN');
          } catch {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
            opsApi.setToken(null);
          }
        }
      } finally {
        if (active) setIsHydrating(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  // Realtime WebSocket synchronization + stale detection + reconnection refresh
  useEffect(() => {
    if (!token || !user || user.role !== 'OPERATIONS_ADMIN') {
      opsRealtime.disconnect();
      return;
    }

    const unsubStatus = opsRealtime.onStatusChange((connected) => {
      setIsWsConnected(connected);
      if (connected) {
        setIsStale(false);
        setLastUpdateAt(new Date().toISOString());
        const seq = opsRealtime.getLastEventSeq();
        if (seq > 0) {
          void opsApi
            .getReplayEvents(seq)
            .then((replay) => {
              if (replay.latestSeq > seq) {
                opsRealtime.advanceEventSeq(replay.latestSeq);
              }
            })
            .catch(() => {
              // ignore replay fallback race; query invalidation below refreshes full authoritative view
            });
        }
        void queryClient.invalidateQueries({ queryKey: ['ops'] });
      }
    });

    let lastHighFreqPulseMs = 0;
    const unsubEvents = opsRealtime.onEvent((env) => {
      const nowMs = Date.now();
      const isHighFreqTick =
        env.eventType === 'TRAIN_POSITION_UPDATED' ||
        env.eventType === 'SIMULATION_CLOCK_UPDATED';

      // Throttle global context state updates during high-frequency position ticks to avoid 5+ full-tree re-renders/sec
      if (!isHighFreqTick || nowMs - lastHighFreqPulseMs >= 1500) {
        lastHighFreqPulseMs = nowMs;
        setLastUpdateAt(env.timestamp || new Date(nowMs).toISOString());
        setIsStale(false);
        if (!isHighFreqTick) {
          setRecentLiveEvents((prev) => [env, ...prev].slice(0, 30));
        }
      }

      const shouldReplaceSim = (
        prevSim: {
          trainRunId?: number;
          phase?: string;
          eventSeq?: number;
          elapsedSimMinutes?: number;
          updatedAt?: string;
        } | undefined,
        incSim: {
          trainRunId?: number;
          phase?: string;
          eventSeq?: number;
          elapsedSimMinutes?: number;
          updatedAt?: string;
        }
      ) => {
        if (!prevSim) return true;
        if (prevSim.trainRunId && incSim.trainRunId && Number(prevSim.trainRunId) !== Number(incSim.trainRunId)) {
          return false;
        }
        const isReset = incSim.phase === 'SCHEDULED' && (incSim.elapsedSimMinutes ?? 0) === 0;
        const isCancelled = incSim.phase === 'CANCELLED';
        if (!isReset && !isCancelled) {
          if (typeof incSim.eventSeq === 'number' && typeof prevSim.eventSeq === 'number') {
            if (incSim.eventSeq < prevSim.eventSeq) return false;
          }
          if (prevSim.phase === 'ARRIVED' && incSim.phase !== 'ARRIVED') return false;
          const prevMs = prevSim.updatedAt ? Date.parse(prevSim.updatedAt) : NaN;
          const incMs = incSim.updatedAt ? Date.parse(incSim.updatedAt) : NaN;
          if (Number.isFinite(prevMs) && Number.isFinite(incMs) && incMs < prevMs) return false;
        }
        return true;
      };

      // Reconcile centralized clock updates monotonically by version (reject stale events)
      const incomingClock = env.payload?.clock as SimulationClockDto | undefined;
      if (env.eventType === 'SIMULATION_CLOCK_UPDATED' && incomingClock) {
        queryClient.setQueryData<{ clock: SimulationClockDto } | undefined>(
          ['ops', 'clock', incomingClock.environment],
          (prev) => {
            if (prev?.clock && incomingClock.version < prev.clock.version) {
              return prev;
            }
            return { clock: incomingClock };
          }
        );
      }

      // Reconcile incoming run snapshot directly into query caches for smooth frame updates
      const incomingSim = env.payload?.simulation as
        | {
            scheduleId?: number;
            trainRunId?: number;
            phase?: string;
            eventSeq?: number;
            elapsedSimMinutes?: number;
            updatedAt?: string;
          }
        | undefined;
      if (incomingSim && typeof incomingSim.scheduleId === 'number') {
        queryClient.setQueryData<{ trains?: Array<Record<string, unknown>>; clock?: SimulationClockDto } | undefined>(
          ['ops', 'trains'],
          (prev) => {
            if (!prev?.trains) return prev;
            let changed = false;
            const nextTrains = prev.trains.map((item) => {
              if (Number(item.scheduleId) !== Number(incomingSim.scheduleId)) return item;
              const prevSim = item.simulation as typeof incomingSim | undefined;
              if (!shouldReplaceSim(prevSim, incomingSim)) return item;
              changed = true;
              return {
                ...item,
                trainRunId: incomingSim.trainRunId ?? item.trainRunId,
                simulation: incomingSim,
              };
            });
            return changed ? { ...prev, trains: nextTrains } : prev;
          }
        );
      }

      // Invalidate relevant authoritative queries so UI stays synced without flooding HTTP on high-freq WS ticks
      if (env.eventType !== 'TRAIN_POSITION_UPDATED' && env.eventType !== 'SIMULATION_CLOCK_UPDATED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'overview'] });
      }
      if (env.eventType !== 'TRAIN_POSITION_UPDATED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'trains'] });
      }
      if (env.eventType !== 'SIMULATION_CLOCK_UPDATED' && env.eventType !== 'TRAIN_POSITION_UPDATED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'events'] });
      }

      if (env.scheduleId && env.eventType !== 'TRAIN_POSITION_UPDATED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'train', env.scheduleId] });
      }
      if (env.eventType === 'PLATFORM_CHANGED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'platforms'] });
        void queryClient.invalidateQueries({ queryKey: ['ops', 'bookings'] });
      }
      if (env.eventType === 'PASSENGER_BOARDED' || env.eventType === 'BOARDING_STARTED' || env.eventType === 'JOURNEY_COMPLETED') {
        void queryClient.invalidateQueries({ queryKey: ['ops', 'bookings'] });
        void queryClient.invalidateQueries({ queryKey: ['ops', 'platforms'] });
      }
    });

    opsRealtime.connect(token);

    // Stale detection & fallback polling if WS disconnects
    const interval = setInterval(() => {
      if (!opsRealtime.isConnected()) {
        setIsStale(true);
        void queryClient.invalidateQueries({ queryKey: ['ops', 'overview'] });
      }
    }, 6000);

    return () => {
      unsubStatus();
      unsubEvents();
      clearInterval(interval);
    };
  }, [token, user, queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    const res = await opsApi.login(email, password);
    opsApi.setToken(res.token);
    localStorage.setItem(TOKEN_STORAGE_KEY, res.token);
    setToken(res.token);
    setUser(res.user);
    setAccessDenied(res.user.role !== 'OPERATIONS_ADMIN');
    setLastUpdateAt(new Date().toISOString());
    if (!stationsQuery.data?.length) {
      void stationsQuery.refetch();
    }
  }, [stationsQuery]);

  const refetchStations = useCallback(() => {
    void stationsQuery.refetch();
  }, [stationsQuery]);

  const stationsLoading = stationsQuery.isLoading || stationsQuery.isFetching;
  const stationsError = stationsQuery.error ? (stationsQuery.error as Error).message : null;

  const value = useMemo<OperationsContextValue>(
    () => ({
      isHydrating,
      token,
      user,
      accessDenied,
      stations,
      stationsLoading,
      stationsError,
      refetchStations,
      isWsConnected,
      lastUpdateAt,
      isStale,
      toasts,
      recentLiveEvents,
      pushToast,
      dismissToast,
      signIn,
      signOut,
    }),
    [
      isHydrating,
      token,
      user,
      accessDenied,
      stations,
      stationsLoading,
      stationsError,
      refetchStations,
      isWsConnected,
      lastUpdateAt,
      isStale,
      toasts,
      recentLiveEvents,
      pushToast,
      dismissToast,
      signIn,
      signOut,
    ]
  );

  return <OperationsContext.Provider value={value}>{children}</OperationsContext.Provider>;
};

export function useOperations(): OperationsContextValue {
  const ctx = useContext(OperationsContext);
  if (!ctx) throw new Error('useOperations must be used inside OperationsProvider');
  return ctx;
}
