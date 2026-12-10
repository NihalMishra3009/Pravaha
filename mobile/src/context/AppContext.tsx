import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  JourneyOrchestrationSnapshot,
  JourneyRecoveryOfferDto,
  JourneyShareLinkDto,
  PassengerCheckpoint,
  RunMode,
  SimulationClockDto,
} from '@pravaha/contracts';
import * as SecureStore from 'expo-secure-store';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { FALLBACK_MAHSR_STATIONS } from '../constants/stations';
import i18n, { setI18nLanguage } from '../i18n';
import {
  isBookingCancelled,
  isBookingCompleted,
  selectPrimaryActiveBooking,
} from '../services/activeJourneyUtils';
import { ApiError, apiClient } from '../services/apiClient';
import { classifyAuthFailure, logAuthStage } from '../services/authDiagnostics';
import {
  DevicePermissionState,
  getLocationPermissionState,
  getNotificationPermissionState,
  requestForegroundLocationPermission,
  requestNotificationPermission,
} from '../services/devicePermissions';
import {
  consumePendingPushTap,
  markPushTapHandledOnce,
  parseDeepLinkPayload,
  RawPushTapPayload,
} from '../services/notificationDeepLink';
import {
  ensureAndroidNotificationChannels,
  subscribePushLifecycleListeners,
  syncFcmTokenWithBackend,
  unregisterFcmTokenOnLogout,
} from '../services/pushNotifications';
import { signOutFirebaseSilently } from '../services/firebasePhoneAuth';
import { signOutGoogleSilently } from '../services/googleAuth';
import { reconcileClockSnapshot, reconcileRunSimulation } from '../services/clockSync';
import { useClerkBridge } from './ClerkBridge';
import {
  computeUnreadNotificationCount,
  markAllNotificationsReadInList,
  markNotificationReadInList,
  mergeIncomingNotification,
} from '../services/notificationUtils';
import {
  evaluateDataFreshness,
  formatDataFreshnessLabel,
  OfflineStore,
} from '../services/offlineStore';
import { realtimeClient, RealtimeEnvelope } from '../services/realtimeClient';
import {
  AccessibilityPrefs,
  AppNotification,
  BookingDetail,
  LanguageCode,
  NotificationPrefs,
  RecentSearch,
  SimulationStateSnapshot,
  Station,
  UserProfile,
} from '../types/models';

const STORAGE_TOKEN_KEY = 'mahsr_auth_token';
const STORAGE_USER_KEY = 'mahsr_user_profile';
const STORAGE_AUTH_MODE_KEY = 'mahsr_auth_mode';
const STORAGE_RECENT_SEARCHES_KEY = 'mahsr_recent_searches';
const STORAGE_LANG_KEY = 'mahsr_language';

type AuthModeKind = 'clerk' | 'guest' | 'legacy';

const offlineSecureAdapter =
  Platform.OS === 'web'
    ? undefined
    : {
        getItem: (key: string) => SecureStore.getItemAsync(key),
        setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
        removeItem: (key: string) => SecureStore.deleteItemAsync(key),
      };

const offlineStore = new OfflineStore(AsyncStorage, offlineSecureAdapter);

export { offlineStore };

async function readSecureToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    return AsyncStorage.getItem(STORAGE_TOKEN_KEY);
  }
  try {
    const secure = await SecureStore.getItemAsync(STORAGE_TOKEN_KEY);
    if (secure) return secure;
  } catch {
    // Fallback gracefully to legacy storage if Android Keystore throws
  }
  const legacy = await AsyncStorage.getItem(STORAGE_TOKEN_KEY);
  if (legacy) {
    try {
      await SecureStore.setItemAsync(STORAGE_TOKEN_KEY, legacy);
      await AsyncStorage.removeItem(STORAGE_TOKEN_KEY);
    } catch {
      // Keep legacy token readable offline if SecureStore write fails
    }
    return legacy;
  }
  return null;
}

async function writeSecureToken(token: string): Promise<void> {
  if (Platform.OS === 'web') {
    await AsyncStorage.setItem(STORAGE_TOKEN_KEY, token);
    return;
  }
  try {
    await SecureStore.setItemAsync(STORAGE_TOKEN_KEY, token);
  } catch {
    await AsyncStorage.setItem(STORAGE_TOKEN_KEY, token);
  }
}

async function clearSecureToken(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_TOKEN_KEY).catch(() => {});
  if (Platform.OS !== 'web') {
    await SecureStore.deleteItemAsync(STORAGE_TOKEN_KEY).catch(() => {});
  }
}

interface AppContextValue {
  isHydrating: boolean;
  hydrationError: string | null;
  retryHydration: () => Promise<void>;
  token: string | null;
  user: UserProfile | null;
  language: LanguageCode;
  stations: Station[];
  bookings: BookingDetail[];
  activeBooking: BookingDetail | null;
  selectedBookingId: string | null;
  setSelectedBookingId: (id: string | null) => void;
  justBoardedBookingId: string | null;
  clearJustBoarded: () => void;
  simulationBySchedule: Record<number, SimulationStateSnapshot>;
  simulationByRun: Record<number, SimulationStateSnapshot>;
  simulationClock: SimulationClockDto | null;
  notifications: AppNotification[];
  unreadCount: number;
  notificationsLoading: boolean;
  notificationsError: string | null;
  recentSearches: RecentSearch[];
  isRealtimeConnected: boolean;
  isOnline: boolean;
  isStaleData: boolean;
  lastSyncedAt: string | null;
  dataFreshnessLabel: string;
  pendingOfflineActionsCount: number;
  orchestrationByBooking: Record<string, JourneyOrchestrationSnapshot>;
  recoveryByBooking: Record<string, JourneyRecoveryOfferDto[]>;
  bannerNotification: AppNotification | null;
  dismissBanner: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    preferredLanguage?: LanguageCode;
  }) => Promise<void>;
  requestPhoneOtp: (phone: string) => Promise<{
    sent: boolean;
    expiresInSeconds: number;
    resendCooldownSeconds: number;
  }>;
  verifyPhoneOtp: (payload: {
    phone: string;
    otp: string;
    fullName?: string;
  }) => Promise<void>;
  authenticateWithFirebasePhoneToken: (idToken: string, fullName?: string) => Promise<void>;
  requestEmailOtp: (email: string) => Promise<{
    sent: boolean;
    expiresInSeconds: number;
    resendCooldownSeconds: number;
  }>;
  verifyEmailOtp: (payload: {
    email: string;
    otp: string;
    fullName?: string;
  }) => Promise<void>;
  authenticateWithGoogleToken: (idToken: string) => Promise<void>;
  clerkEnabled: boolean;
  requestClerkEmailOtp: (email: string) => Promise<void>;
  verifyClerkEmailOtp: (payload: { code: string; fullName?: string }) => Promise<void>;
  signInWithClerkGoogle: () => Promise<{ cancelled: boolean }>;
  continueAsGuest: (fullName?: string, lang?: LanguageCode) => Promise<void>;
  signOut: () => Promise<void>;
  setLanguage: (lang: LanguageCode) => Promise<void>;
  updatePreferences: (payload: {
    fullName?: string;
    phone?: string;
    preferredLanguage?: LanguageCode;
    notificationPrefs?: Partial<NotificationPrefs>;
    accessibilityPrefs?: Partial<AccessibilityPrefs>;
  }) => Promise<void>;
  refreshBookings: () => Promise<void>;
  refreshNotifications: (options?: { showLoading?: boolean }) => Promise<void>;
  refreshSimulation: (
    scheduleId: number,
    scope?: { trainRunId?: number; runDate?: string; runMode?: RunMode }
  ) => Promise<void>;
  refreshClock: () => Promise<void>;
  refreshOrchestration: (bookingId: string) => Promise<JourneyOrchestrationSnapshot | null>;
  updateCheckpoint: (
    bookingId: string,
    checkpoint: Exclude<PassengerCheckpoint, 'NONE'>
  ) => Promise<JourneyOrchestrationSnapshot | null>;
  acknowledgeRecommendation: (recommendationId: string, bookingId: string) => Promise<void>;
  refreshRecovery: (bookingId: string) => Promise<JourneyRecoveryOfferDto[]>;
  acceptRecoveryOffer: (offerId: string) => Promise<BookingDetail | null>;
  requestRecoveryAssistance: (offerId: string, bookingId: string, note?: string) => Promise<void>;
  createShareLink: (
    bookingId: string,
    expiresInHours?: number,
    label?: string
  ) => Promise<{
    shareLink: JourneyShareLinkDto;
    shareToken: string;
    shareUrl: string;
    isLocalDevUrl?: boolean;
    urlGuidance?: string;
  }>;
  listShareLinks: (bookingId: string) => Promise<JourneyShareLinkDto[]>;
  revokeShareLink: (shareLinkId: string) => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  addRecentSearch: (search: RecentSearch) => Promise<void>;
  notificationPermission: DevicePermissionState;
  locationPermission: DevicePermissionState;
  pushDeviceSynced: boolean;
  pushServerStatus: {
    fcmConfigured: boolean;
    projectId: string;
    reason: string | null;
    activeDeviceCount: number;
  } | null;
  pendingPushTap: RawPushTapPayload | null;
  clearPendingPushTap: () => void;
  refreshDevicePermissions: () => Promise<void>;
  requestDeviceNotificationPermission: () => Promise<DevicePermissionState>;
  requestDeviceLocationPermission: () => Promise<DevicePermissionState>;
  syncPushDeviceRegistration: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isHydrating, setIsHydrating] = useState(true);
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [language, setLanguageState] = useState<LanguageCode>('en');
  const [stations, setStations] = useState<Station[]>(FALLBACK_MAHSR_STATIONS);
  const [bookings, setBookings] = useState<BookingDetail[]>([]);
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [simulationBySchedule, setSimulationBySchedule] = useState<
    Record<number, SimulationStateSnapshot>
  >({});
  const [simulationByRun, setSimulationByRun] = useState<
    Record<number, SimulationStateSnapshot>
  >({});
  const [simulationClock, setSimulationClock] = useState<SimulationClockDto | null>(null);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>([]);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [pendingOfflineActionsCount, setPendingOfflineActionsCount] = useState(0);
  const [orchestrationByBooking, setOrchestrationByBooking] = useState<
    Record<string, JourneyOrchestrationSnapshot>
  >({});
  const [recoveryByBooking, setRecoveryByBooking] = useState<
    Record<string, JourneyRecoveryOfferDto[]>
  >({});
  const [bannerNotification, setBannerNotification] = useState<AppNotification | null>(null);
  const [justBoardedBookingId, setJustBoardedBookingId] = useState<string | null>(null);
  const [notificationPermission, setNotificationPermission] = useState<DevicePermissionState>({
    status: 'undetermined',
    canAskAgain: true,
  });
  const [locationPermission, setLocationPermission] = useState<DevicePermissionState>({
    status: 'undetermined',
    canAskAgain: true,
  });
  const [pushDeviceSynced, setPushDeviceSynced] = useState(false);
  const [pushServerStatus, setPushServerStatus] = useState<{
    fcmConfigured: boolean;
    projectId: string;
    reason: string | null;
    activeDeviceCount: number;
  } | null>(null);
  const [pendingPushTap, setPendingPushTap] = useState<RawPushTapPayload | null>(null);

  const clerk = useClerkBridge();
  const clerkRef = useRef(clerk);
  clerkRef.current = clerk;
  const authModeRef = useRef<AuthModeKind | null>(null);
  const wasClerkSignedInRef = useRef(false);
  const clerkSyncInFlightRef = useRef(false);
  const clerkSyncPromiseRef = useRef<Promise<void> | null>(null);
  const interactiveClerkAuthRef = useRef(false);
  const languageRef = useRef<LanguageCode>('en');
  languageRef.current = language;

  const seenBannerIds = useRef<Set<string>>(new Set());
  const prevBookingStatesRef = useRef<Map<string, string>>(new Map());
  const hasHydratedBookingsRef = useRef(false);
  const activeUserIdRef = useRef<string | null>(null);
  activeUserIdRef.current = user?.id ?? null;

  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;
  const lastSimPersistAtRef = useRef<number>(0);
  const bookingsRef = useRef<BookingDetail[]>([]);
  bookingsRef.current = bookings;
  const selectedBookingIdRef = useRef<string | null>(null);
  selectedBookingIdRef.current = selectedBookingId;
  const orchestrationRef = useRef<Record<string, JourneyOrchestrationSnapshot>>({});
  orchestrationRef.current = orchestrationByBooking;
  const recoveryRef = useRef<Record<string, JourneyRecoveryOfferDto[]>>({});
  recoveryRef.current = recoveryByBooking;
  const simulationClockRef = useRef<SimulationClockDto | null>(null);
  simulationClockRef.current = simulationClock;
  const notificationsRef = useRef<AppNotification[]>([]);
  notificationsRef.current = notifications;
  const unreadCountRef = useRef(0);
  unreadCountRef.current = unreadCount;

  const resolvePinnedRunId = useCallback((scheduleId: number): number | undefined => {
    const selectedId = selectedBookingIdRef.current;
    if (selectedId) {
      const selected = bookingsRef.current.find(
        (b) => b.id === selectedId && b.scheduleId === scheduleId && b.trainRunId
      );
      if (selected?.trainRunId != null) {
        const parsed = Number(selected.trainRunId);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    const active = bookingsRef.current.find(
      (b) =>
        b.scheduleId === scheduleId &&
        b.journeyState !== 'CANCELLED' &&
        b.journeyState !== 'COMPLETED' &&
        b.trainRunId
    );
    if (active?.trainRunId != null) {
      const parsed = Number(active.trainRunId);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    const anyMatch = bookingsRef.current.find((b) => b.scheduleId === scheduleId && b.trainRunId);
    if (anyMatch?.trainRunId != null) {
      const parsed = Number(anyMatch.trainRunId);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return undefined;
  }, []);

  const hydrateOfflineSnapshot = useCallback(async (uid: string) => {
    const [cachedBookings, cachedNotifs, cachedSims, cachedOrch, cachedRec, syncMeta, queue] =
      await Promise.all([
        offlineStore.loadBookings(uid),
        offlineStore.loadNotifications(uid),
        offlineStore.loadSimulations(uid),
        offlineStore.loadAllOrchestrations(uid),
        offlineStore.loadAllRecoveryOffers(uid),
        offlineStore.loadSyncMetadata(uid),
        offlineStore.loadMutationQueue(uid),
      ]);

    if (cachedBookings.length > 0) setBookings(cachedBookings);
    if (cachedNotifs.notifications.length > 0) {
      notificationsRef.current = cachedNotifs.notifications;
      setNotifications(cachedNotifs.notifications);
      setUnreadCount(computeUnreadNotificationCount(cachedNotifs.notifications));
    }
    if (Object.keys(cachedSims).length > 0) {
      setSimulationBySchedule(cachedSims);
      const cachedByRun: Record<number, SimulationStateSnapshot> = {};
      for (const s of Object.values(cachedSims)) {
        const rid = s.trainRunId != null ? Number(s.trainRunId) : NaN;
        if (Number.isFinite(rid) && rid > 0) {
          cachedByRun[rid] = reconcileRunSimulation(cachedByRun[rid], s, rid) ?? s;
        }
      }
      if (Object.keys(cachedByRun).length > 0) {
        setSimulationByRun(cachedByRun);
      }
    }
    if (Object.keys(cachedOrch).length > 0) setOrchestrationByBooking(cachedOrch);
    if (Object.keys(cachedRec).length > 0) setRecoveryByBooking(cachedRec);
    if (syncMeta.lastSyncedAt) setLastSyncedAt(syncMeta.lastSyncedAt);
    if (syncMeta.lastEventSeq > 0) realtimeClient.advanceEventSeq(syncMeta.lastEventSeq);
    setPendingOfflineActionsCount(queue.length);
  }, []);

  const refreshBookings = useCallback(async () => {
    if (!apiClient) return;
    try {
      const res = await apiClient.getBookings();
      setIsOnline(true);
      const nowIso = new Date().toISOString();
      setLastSyncedAt(nowIso);

      const prevMap = prevBookingStatesRef.current;

      if (hasHydratedBookingsRef.current) {
        for (const b of res.bookings) {
          const prevState = prevMap.get(b.id);
          if (
            prevState &&
            ['BOOKED', 'AT_STATION', 'BOARDING'].includes(prevState) &&
            b.journeyState === 'ONBOARD'
          ) {
            setSelectedBookingId(b.id);
            setJustBoardedBookingId(b.id);
          }
        }
      }

      const nextMap = new Map<string, string>();
      for (const b of res.bookings) {
        nextMap.set(b.id, b.journeyState);
      }
      prevBookingStatesRef.current = nextMap;
      hasHydratedBookingsRef.current = true;

      setBookings(res.bookings);
      bookingsRef.current = res.bookings;
      if (selectedBookingIdRef.current) {
        const selected = res.bookings.find((b) => b.id === selectedBookingIdRef.current);
        if (!selected || isBookingCancelled(selected)) {
          setSelectedBookingId(null);
        }
      }
      const sims: Record<number, SimulationStateSnapshot> = {};
      const runSims: Record<number, SimulationStateSnapshot> = {};
      const preferredRunBySchedule = new Map<number, number>();
      for (const b of res.bookings) {
        realtimeClient.subscribeSchedule(b.scheduleId);
        if (b.trainRunId != null) {
          const rid = Number(b.trainRunId);
          if (Number.isFinite(rid) && rid > 0) {
            realtimeClient.subscribeRun(rid);
          }
        }
        if (b.simulation) {
          const simRid =
            b.simulation.trainRunId != null
              ? Number(b.simulation.trainRunId)
              : b.trainRunId != null
              ? Number(b.trainRunId)
              : NaN;
          if (Number.isFinite(simRid) && simRid > 0) {
            const normalizedSim = { ...b.simulation, trainRunId: simRid };
            runSims[simRid] =
              reconcileRunSimulation(runSims[simRid], normalizedSim, simRid) ?? normalizedSim;
          }
        }
      }
      for (const b of res.bookings) {
        if (!b.simulation) continue;
        const sid = b.scheduleId;
        if (!preferredRunBySchedule.has(sid)) {
          const pinned = resolvePinnedRunId(sid);
          if (pinned) preferredRunBySchedule.set(sid, pinned);
        }
        const pinnedId = preferredRunBySchedule.get(sid);
        const simRid =
          b.simulation.trainRunId != null
            ? Number(b.simulation.trainRunId)
            : b.trainRunId != null
            ? Number(b.trainRunId)
            : undefined;
        if (!pinnedId || simRid === pinnedId) {
          sims[sid] = b.simulation;
        }
      }
      setSimulationByRun((prev) => {
        if (Object.keys(runSims).length === 0) return prev;
        const merged = { ...prev };
        for (const [ridStr, incomingSim] of Object.entries(runSims)) {
          const rid = Number(ridStr);
          const reconciled = reconcileRunSimulation(merged[rid], incomingSim, rid);
          if (reconciled) merged[rid] = reconciled;
        }
        return merged;
      });
      setSimulationBySchedule((prev) => {
        const merged = { ...prev };
        for (const [sidStr, incomingSim] of Object.entries(sims)) {
          const sid = Number(sidStr);
          const pinnedId = preferredRunBySchedule.get(sid);
          const reconciled = reconcileRunSimulation(merged[sid], incomingSim, pinnedId);
          if (reconciled) merged[sid] = reconciled;
        }
        if (activeUserIdRef.current) {
          void offlineStore.saveSimulations(activeUserIdRef.current, merged);
        }
        return merged;
      });
      if (activeUserIdRef.current) {
        await offlineStore.saveBookings(activeUserIdRef.current, res.bookings);
        await offlineStore.updateSyncMetadata(activeUserIdRef.current, { lastSyncedAt: nowIso });
      }
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        setIsOnline(false);
      }
    }
  }, []);

  const refreshNotifications = useCallback(
    async (options?: { showLoading?: boolean }) => {
      const showLoading = Boolean(options?.showLoading);
      if (showLoading) {
        setNotificationsLoading(true);
        setNotificationsError(null);
      }
      try {
        const res = await apiClient.getNotifications();
        setIsOnline(true);
        setNotificationsError(null);
        notificationsRef.current = res.notifications;
        setNotifications(res.notifications);
        setUnreadCount(res.unreadCount);
        if (activeUserIdRef.current) {
          await offlineStore.saveNotifications(
            activeUserIdRef.current,
            res.notifications,
            res.unreadCount
          );
        }
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) {
          setIsOnline(false);
          setNotificationsError(
            err instanceof Error ? err.message : 'Unable to refresh notifications'
          );
        }
      } finally {
        if (showLoading) {
          setNotificationsLoading(false);
        }
      }
    },
    []
  );

  const refreshClock = useCallback(async () => {
    try {
      const res = await apiClient.getSimulationClock('LIVE');
      setIsOnline(true);
      setSimulationClock((prev) => reconcileClockSnapshot(prev, res.clock));
    } catch {
      // keep last known authoritative clock
    }
  }, []);

  const refreshSimulation = useCallback(
    async (
      scheduleId: number,
      scope?: { trainRunId?: number; runDate?: string; runMode?: RunMode }
    ) => {
      try {
        const pinnedId = scope?.trainRunId ?? resolvePinnedRunId(scheduleId);
        const res = await apiClient.getSimulatorStatus(scheduleId, {
          ...scope,
          ...(pinnedId && !scope?.trainRunId ? { trainRunId: pinnedId } : {}),
        });
        setIsOnline(true);
        const incomingRunId =
          res.simulation?.trainRunId != null ? Number(res.simulation.trainRunId) : pinnedId;
        if (incomingRunId && Number.isFinite(incomingRunId)) {
          setSimulationByRun((prev) => {
            const nextRunSim = reconcileRunSimulation(prev[incomingRunId], res.simulation, incomingRunId);
            if (!nextRunSim || nextRunSim === prev[incomingRunId]) return prev;
            return { ...prev, [incomingRunId]: nextRunSim };
          });
        }
        setSimulationBySchedule((prev) => {
          const nextSim = reconcileRunSimulation(prev[scheduleId], res.simulation, pinnedId);
          if (!nextSim || nextSim === prev[scheduleId]) return prev;
          const next = { ...prev, [scheduleId]: nextSim };
          if (activeUserIdRef.current) {
            void offlineStore.saveSimulations(activeUserIdRef.current, next);
          }
          return next;
        });
      } catch {
        setIsOnline(false);
      }
    },
    [resolvePinnedRunId]
  );

  const refreshOrchestration = useCallback(
    async (bookingId: string): Promise<JourneyOrchestrationSnapshot | null> => {
      try {
        const res = await apiClient.getBookingOrchestration(bookingId);
        setIsOnline(true);
        setOrchestrationByBooking((prev) => ({ ...prev, [bookingId]: res.orchestration }));
        if (activeUserIdRef.current) {
          await offlineStore.saveOrchestrationSnapshot(
            activeUserIdRef.current,
            bookingId,
            res.orchestration
          );
        }
        return res.orchestration;
      } catch {
        setIsOnline(false);
        return orchestrationRef.current[bookingId] ?? null;
      }
    },
    []
  );

  const refreshRecovery = useCallback(
    async (bookingId: string): Promise<JourneyRecoveryOfferDto[]> => {
      try {
        const res = await apiClient.getRecoveryOptions(bookingId);
        setIsOnline(true);
        setRecoveryByBooking((prev) => ({ ...prev, [bookingId]: res.offers }));
        if (activeUserIdRef.current) {
          await offlineStore.saveRecoveryOffers(activeUserIdRef.current, bookingId, res.offers);
        }
        return res.offers;
      } catch {
        setIsOnline(false);
        return recoveryRef.current[bookingId] ?? [];
      }
    },
    []
  );

  const flushPendingOfflineActions = useCallback(async () => {
    const uid = activeUserIdRef.current;
    if (!uid) return;
    const outcome = await offlineStore.flushMutationQueue(uid, {
      markNotificationRead: async (id) => {
        await apiClient.markNotificationRead(id);
      },
      markAllNotificationsRead: async () => {
        await apiClient.markAllNotificationsRead();
      },
      updateCheckpoint: async (bookingId, checkpoint, idempotencyKey, clientUpdatedAt) => {
        if (checkpoint === 'NONE') return;
        await apiClient.updateBookingCheckpoint(
          bookingId,
          checkpoint,
          idempotencyKey,
          clientUpdatedAt
        );
      },
      acknowledgeRecommendation: async (recommendationId, idempotencyKey) => {
        await apiClient.acknowledgeRecommendation(recommendationId, idempotencyKey);
      },
      updatePreferences: async (payload) => {
        await apiClient.updatePreferences(payload);
      },
      requestAssistance: async (bookingId, note, idempotencyKey) => {
        await apiClient.requestAssistance(bookingId, note, idempotencyKey);
      },
    });
    setPendingOfflineActionsCount(outcome.remainingQueue.length);
  }, []);

  const hydrationMountedRef = useRef(true);
  useEffect(() => {
    hydrationMountedRef.current = true;
    return () => {
      hydrationMountedRef.current = false;
    };
  }, []);

  const runInitialHydration = useCallback(async () => {
    const isActive = () => hydrationMountedRef.current;
    const finishHydration = () => {
      if (isActive()) setIsHydrating(false);
    };
    const maxHydrationTimer = setTimeout(finishHydration, 4000);
    if (isActive()) setHydrationError(null);

    try {
      const [storedToken, storedUserRaw, storedAuthMode, storedSearches, storedLang, cachedStations] =
        await Promise.all([
          readSecureToken().catch(() => null),
          AsyncStorage.getItem(STORAGE_USER_KEY).catch(() => null),
          AsyncStorage.getItem(STORAGE_AUTH_MODE_KEY).catch(() => null),
          AsyncStorage.getItem(STORAGE_RECENT_SEARCHES_KEY).catch(() => null),
          AsyncStorage.getItem(STORAGE_LANG_KEY).catch(() => null),
          offlineStore.loadStations().catch(() => null),
        ]);

      if (storedAuthMode === 'clerk' || storedAuthMode === 'guest' || storedAuthMode === 'legacy') {
        authModeRef.current = storedAuthMode;
      }

      if (storedSearches && isActive()) {
        try {
          setRecentSearches(JSON.parse(storedSearches));
        } catch {
          // ignore
        }
      }
      if (storedLang && isActive()) {
        const validLang = storedLang as LanguageCode;
        setLanguageState(validLang);
        setI18nLanguage(validLang);
      }
      if (isActive() && cachedStations?.stations.length === 12) {
        setStations(cachedStations.stations);
      }

      // Refresh official 12 stations from backend in background (never block splash)
      void (async () => {
        try {
          const stRes = await apiClient.getStations(4000);
          if (isActive() && stRes.stations.length === 12) {
            setStations(stRes.stations);
            void offlineStore.saveStations(stRes.stations);
          }
        } catch {
          // Keep cached or fallback 12 stations cleanly
        }
      })();

      if (storedAuthMode === 'clerk' && clerkRef.current.clerkEnabled) {
        let hasCachedUser = false;
        if (storedUserRaw && isActive()) {
          try {
            const cachedUser = JSON.parse(storedUserRaw) as UserProfile;
            hasCachedUser = true;
            setToken(storedToken || 'clerk-session');
            setUser(cachedUser);
            await hydrateOfflineSnapshot(cachedUser.id);
          } catch {
            // ignore corrupt user cache
          }
        }
        if (hasCachedUser) {
          finishHydration();
        }
        // Clerk sync effect handles live token verification & fresh session sync once Clerk finishes loading
        return;
      }

      if (storedToken) {
        apiClient.setTokenProvider(null);
        realtimeClient.setTokenProvider(null);
        apiClient.setToken(storedToken);
        let cachedUserId: string | null = null;
        let hasCachedUser = false;
        if (storedUserRaw && isActive()) {
          try {
            const cachedUser = JSON.parse(storedUserRaw) as UserProfile;
            cachedUserId = cachedUser.id;
            hasCachedUser = true;
            setToken(storedToken);
            setUser(cachedUser);
            await hydrateOfflineSnapshot(cachedUser.id);
          } catch {
            // ignore corrupt user cache
          }
        }

        // Once offline user snapshot is ready, let app render immediately while validating in background
        if (hasCachedUser) {
          finishHydration();
        }

        try {
          const meRes = await apiClient.getMe(4000);
          if (isActive()) {
            setIsOnline(true);
            setHydrationError(null);
            if (cachedUserId && cachedUserId !== meRes.user.id) {
              await offlineStore.clearUserCache(cachedUserId);
            }
            await offlineStore.clearOtherUserCaches(meRes.user.id);
            setToken(storedToken);
            setUser(meRes.user);
            const resolvedLang = (storedLang as LanguageCode) || meRes.user.preferredLanguage;
            setLanguageState(resolvedLang);
            setI18nLanguage(resolvedLang);
            await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(meRes.user));
            if (!hasCachedUser) {
              finishHydration();
            }
            await flushPendingOfflineActions();
            await Promise.all([refreshBookings(), refreshNotifications(), refreshClock()]);
          }
        } catch (err) {
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
            if (cachedUserId) await offlineStore.clearUserCache(cachedUserId);
            await clearSecureToken();
            await AsyncStorage.removeItem(STORAGE_AUTH_MODE_KEY);
            await AsyncStorage.removeItem(STORAGE_USER_KEY);
            apiClient.setToken(null);
            authModeRef.current = null;
            if (isActive()) {
              setToken(null);
              setUser(null);
            }
          } else if (isActive()) {
            setIsOnline(false);
            if (!hasCachedUser) {
              setHydrationError(
                err instanceof Error ? err.message : 'Unable to reach server during startup.'
              );
            }
          }
        }
      }
    } catch (err) {
      if (isActive()) {
        setHydrationError(err instanceof Error ? err.message : 'Startup initialization failed.');
      }
    } finally {
      clearTimeout(maxHydrationTimer);
      finishHydration();
    }
  }, [flushPendingOfflineActions, hydrateOfflineSnapshot, refreshBookings, refreshClock, refreshNotifications]);

  // Initial hydration (non-blocking against slow/unreachable backend, with 4s fail-safe)
  useEffect(() => {
    void runInitialHydration();
  }, [runInitialHydration]);

  const retryHydration = useCallback(async () => {
    await runInitialHydration();
  }, [runInitialHydration]);

  // Register singleton realtime listeners ONCE cleanly (prevents listener duplication & state feedback loops)
  useEffect(() => {
    let wasConnected = false;

    const unsubConn = realtimeClient.addConnectionListener((connected) => {
      setIsRealtimeConnected(connected);
      if (connected && !wasConnected && tokenRef.current && activeUserIdRef.current) {
        setIsOnline(true);
        const uid = activeUserIdRef.current;
        void (async () => {
          await flushPendingOfflineActions();
          const seq = realtimeClient.getLastEventSeq();
          if (seq > 0) {
            try {
              const replay = await apiClient.getReplayEvents(seq);
              if (replay.latestSeq > seq) {
                realtimeClient.advanceEventSeq(replay.latestSeq);
                await offlineStore.updateSyncMetadata(uid, { lastEventSeq: replay.latestSeq });
              }
            } catch {
              // ignore replay fallback race; full refresh runs immediately below
            }
          }
          await Promise.all([refreshBookings(), refreshNotifications(), refreshClock()]);
        })();
      }
      wasConnected = connected;
    });

    const unsubEvents = realtimeClient.addEventListener((env: RealtimeEnvelope) => {
      if (typeof env.eventSeq === 'number' && activeUserIdRef.current) {
        void offlineStore.updateSyncMetadata(activeUserIdRef.current, {
          lastEventSeq: env.eventSeq,
        });
      }

      if (env.eventType === 'SIMULATION_CLOCK_UPDATED' && env.payload?.clock) {
        const incomingClock = env.payload.clock as SimulationClockDto;
        if (incomingClock.environment === 'LIVE') {
          setSimulationClock((prev) => reconcileClockSnapshot(prev, incomingClock));
        }
      }

      if (env.payload?.simulation) {
        const sim = env.payload.simulation as SimulationStateSnapshot;
        const simRunId = sim.trainRunId != null ? Number(sim.trainRunId) : undefined;
        if (simRunId && Number.isFinite(simRunId)) {
          setSimulationByRun((prev) => {
            const reconciled = reconcileRunSimulation(prev[simRunId], sim, simRunId);
            if (!reconciled || reconciled === prev[simRunId]) return prev;
            return { ...prev, [simRunId]: reconciled };
          });
        }
        const pinnedRunId = resolvePinnedRunId(sim.scheduleId);
        setSimulationBySchedule((prev) => {
          const prevForSchedule = prev[sim.scheduleId];
          const reconciled = reconcileRunSimulation(prevForSchedule, sim, pinnedRunId);
          if (!reconciled || reconciled === prevForSchedule) return prev;
          const next = { ...prev, [sim.scheduleId]: reconciled };
          const nowMs = Date.now();
          const phaseChanged = prevForSchedule?.phase !== reconciled.phase;
          if (activeUserIdRef.current && (phaseChanged || nowMs - lastSimPersistAtRef.current >= 8000)) {
            lastSimPersistAtRef.current = nowMs;
            void offlineStore.saveSimulations(activeUserIdRef.current, next);
          }
          return next;
        });
      }

      if (env.eventType === 'NOTIFICATION_CREATED' && env.payload?.notification) {
        const notif = env.payload.notification as AppNotification;
        const merged = mergeIncomingNotification(notificationsRef.current, notif);
        if (merged.inserted) {
          notificationsRef.current = merged.notifications;
          setNotifications(merged.notifications);
          setUnreadCount(merged.unreadCount);
          if (activeUserIdRef.current) {
            void offlineStore.saveNotifications(
              activeUserIdRef.current,
              merged.notifications,
              merged.unreadCount
            );
          }
        }
        if (!seenBannerIds.current.has(notif.id)) {
          seenBannerIds.current.add(notif.id);
          setBannerNotification(notif);
        }
      }

      if (
        env.eventType === 'RECOMMENDATION_UPDATED' ||
        env.eventType === 'RECOVERY_UPDATED' ||
        env.eventType === 'PASSENGER_CHECKPOINT_UPDATED'
      ) {
        const bId =
          typeof env.payload?.bookingId === 'string' ? env.payload.bookingId : undefined;
        if (bId) {
          void refreshOrchestration(bId);
          void refreshRecovery(bId);
        }
      }

      if (
        env.eventType === 'BOOKING_UPDATED' ||
        env.eventType === 'PASSENGER_BOARDED' ||
        env.eventType === 'PLATFORM_CHANGED' ||
        env.eventType === 'TRAIN_DELAYED' ||
        env.eventType === 'BOARDING_STARTED' ||
        env.eventType === 'DESTINATION_APPROACHING' ||
        env.eventType === 'JOURNEY_COMPLETED'
      ) {
        if (env.eventType === 'PASSENGER_BOARDED') {
          const payloadUserId =
            typeof env.payload?.userId === 'string' ? env.payload.userId : undefined;
          const boardedBookingId =
            typeof env.payload?.bookingId === 'string' ? env.payload.bookingId : undefined;
          const matchesUser =
            !payloadUserId ||
            !activeUserIdRef.current ||
            payloadUserId === activeUserIdRef.current;
          if (matchesUser && boardedBookingId) {
            const matchedBooking = bookingsRef.current.find((b) => b.id === boardedBookingId);
            if (matchedBooking && matchedBooking.journeyState !== 'ONBOARD') {
              setSelectedBookingId(boardedBookingId);
              setJustBoardedBookingId(boardedBookingId);
            }
          }
        }
        void refreshBookings();
        void refreshNotifications();
        const targetId =
          selectedBookingIdRef.current ??
          bookingsRef.current.find(
            (b) => b.journeyState !== 'CANCELLED' && b.journeyState !== 'COMPLETED'
          )?.id;
        if (targetId) {
          void refreshOrchestration(targetId);
          void refreshRecovery(targetId);
        }
      }
    });

    return () => {
      unsubConn();
      unsubEvents();
    };
  }, [
    flushPendingOfflineActions,
    refreshBookings,
    refreshClock,
    refreshNotifications,
    refreshOrchestration,
    refreshRecovery,
    resolvePinnedRunId,
  ]);

  // Manage authenticated socket connection lifecycle & fallback polling strictly on [user?.id, token]
  useEffect(() => {
    if (token && user?.id) {
      realtimeClient.connect(token);
      void refreshClock();
    } else {
      realtimeClient.disconnect();
    }

    const pollInterval = setInterval(() => {
      if (tokenRef.current && !realtimeClient.getConnected()) {
        void flushPendingOfflineActions();
        void refreshBookings();
        void refreshNotifications();
        void refreshClock();
      }
    }, 6000);

    return () => {
      clearInterval(pollInterval);
    };
  }, [user?.id, token, flushPendingOfflineActions, refreshBookings, refreshClock, refreshNotifications]);

  const syncPushDeviceRegistration = useCallback(async () => {
    if (!tokenRef.current || !activeUserIdRef.current) return;
    const syncRes = await syncFcmTokenWithBackend(apiClient);
    setPushDeviceSynced(syncRes.synced);
    try {
      const serverStatus = await apiClient.getPushStatus();
      setPushServerStatus({
        fcmConfigured: serverStatus.fcmConfigured,
        projectId: serverStatus.projectId,
        reason: serverStatus.reason,
        activeDeviceCount: serverStatus.activeDeviceCount,
      });
    } catch {
      // Non-blocking push status check
    }
  }, []);

  const refreshDevicePermissions = useCallback(async () => {
    const [notifPerm, locPerm] = await Promise.all([
      getNotificationPermissionState(),
      getLocationPermissionState(),
    ]);
    setNotificationPermission(notifPerm);
    setLocationPermission(locPerm);
    if (tokenRef.current && activeUserIdRef.current) {
      void syncPushDeviceRegistration();
    }
  }, [syncPushDeviceRegistration]);

  const requestDeviceNotificationPermission = useCallback(async (): Promise<DevicePermissionState> => {
    await ensureAndroidNotificationChannels();
    const res = await requestNotificationPermission();
    setNotificationPermission(res);
    if (tokenRef.current && activeUserIdRef.current) {
      await syncPushDeviceRegistration();
    }
    return res;
  }, [syncPushDeviceRegistration]);

  const requestDeviceLocationPermission = useCallback(async (): Promise<DevicePermissionState> => {
    const res = await requestForegroundLocationPermission();
    setLocationPermission(res);
    return res;
  }, []);

  // Initialize Android notification channels & check device permission states on mount
  useEffect(() => {
    void ensureAndroidNotificationChannels();
    void refreshDevicePermissions();
  }, [refreshDevicePermissions]);

  //Foreground resume sync: refresh notifications, bookings, clock, permissions & flush queued actions
  useEffect(() => {
    let appState = AppState.currentState;
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (
        typeof appState === 'string' &&
        appState.match(/inactive|background/) &&
        nextState === 'active'
      ) {
        void refreshDevicePermissions();
        if (tokenRef.current) {
          void (async () => {
            await flushPendingOfflineActions();
            await Promise.all([refreshBookings(), refreshNotifications(), refreshClock()]);
          })();
        }
      }
      appState = nextState;
    });
    return () => {
      subscription.remove();
    };
  }, [
    flushPendingOfflineActions,
    refreshBookings,
    refreshClock,
    refreshDevicePermissions,
    refreshNotifications,
  ]);

  // Register FCM token, handle token refresh, foreground tray alerts, and cold/warm notification taps
  useEffect(() => {
    const queueTapPayload = (payload: RawPushTapPayload | null) => {
      if (!payload) return;
      if (!markPushTapHandledOnce(payload)) return;
      setPendingPushTap(payload);
    };

    void consumePendingPushTap().then(queueTapPayload);
    void Linking.getInitialURL()
      .then((url) => {
        if (url) queueTapPayload(parseDeepLinkPayload(url));
      })
      .catch(() => {});

    const urlSub = Linking.addEventListener('url', ({ url }) => {
      if (url) queueTapPayload(parseDeepLinkPayload(url));
    });

    const pushUnsub = subscribePushLifecycleListeners({
      onTokenRefresh: () => {
        if (tokenRef.current && activeUserIdRef.current) {
          void syncPushDeviceRegistration();
        }
      },
      onForegroundRemoteMessage: () => {
        if (tokenRef.current) {
          void refreshNotifications({ showLoading: false });
          void refreshBookings();
        }
      },
      onNotificationTap: queueTapPayload,
    });

    if (token && user?.id) {
      void syncPushDeviceRegistration();
    } else {
      setPushDeviceSynced(false);
    }

    return () => {
      urlSub.remove();
      pushUnsub();
    };
  }, [user?.id, token, refreshBookings, refreshNotifications, syncPushDeviceRegistration]);

  const applyAuthSession = useCallback(
    async (newToken: string, newUser: UserProfile, mode: AuthModeKind = 'legacy') => {
      const prevUid = activeUserIdRef.current;
      if (prevUid && prevUid !== newUser.id) {
        await offlineStore.clearUserCache(prevUid);
      }
      await offlineStore.clearOtherUserCaches(newUser.id);
      authModeRef.current = mode;
      if (mode !== 'clerk') {
        apiClient.setTokenProvider(null);
        realtimeClient.setTokenProvider(null);
      }
      apiClient.setToken(newToken);
      await writeSecureToken(newToken);
      await AsyncStorage.setItem(STORAGE_AUTH_MODE_KEY, mode);
      await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(newUser));
      await AsyncStorage.setItem(STORAGE_LANG_KEY, newUser.preferredLanguage);
      setToken(newToken);
      setUser(newUser);
      setHydrationError(null);
      setLanguageState(newUser.preferredLanguage);
      setI18nLanguage(newUser.preferredLanguage);
      await hydrateOfflineSnapshot(newUser.id);
      await Promise.all([refreshBookings(), refreshNotifications(), refreshClock()]);
    },
    [hydrateOfflineSnapshot, refreshBookings, refreshClock, refreshNotifications]
  );

  const syncClerkSessionWithBackend = useCallback(
    async (options?: {
      explicitToken?: string | null;
      optionalFullName?: string;
      isInteractive?: boolean;
    }) => {
      if (clerkSyncInFlightRef.current && !options?.isInteractive) {
        if (clerkSyncPromiseRef.current) {
          await clerkSyncPromiseRef.current.catch(() => {});
        }
        return;
      }
      if (options?.isInteractive && clerkSyncPromiseRef.current) {
        await clerkSyncPromiseRef.current.catch(() => {});
      }

      const diagProvider = options?.isInteractive ? 'clerk_google' : 'session';
      clerkSyncInFlightRef.current = true;
      const isInteractive = Boolean(options?.isInteractive);
      const prevMode = authModeRef.current;

      const runSync = async () => {
        try {
          authModeRef.current = 'clerk';
          const dynamicProvider = (forceRefresh?: boolean) =>
            clerkRef.current.getToken(forceRefresh);
          apiClient.setTokenProvider(dynamicProvider);
          realtimeClient.setTokenProvider(dynamicProvider);

          const activeToken =
            options?.explicitToken ||
            (await clerkRef.current.getToken(true)) ||
            (await clerkRef.current.getToken());

          if (!activeToken) {
            if (isInteractive) {
              apiClient.setTokenProvider(null);
              realtimeClient.setTokenProvider(null);
              authModeRef.current = prevMode;
              await clerkRef.current.signOut();
              logAuthStage('auth_failed', diagProvider, {
                category: 'backend_verification_failure',
                code: 'MISSING_SESSION_TOKEN',
              });
              throw new Error('Unable to acquire an active session token. Please try again.');
            }
            if (!activeUserIdRef.current) {
              setIsOnline(false);
            }
            setIsHydrating(false);
            return;
          }

          apiClient.setToken(activeToken);
          const storedLang = await AsyncStorage.getItem(STORAGE_LANG_KEY).catch(() => null);
          logAuthStage('backend_verification_started', diagProvider);
          let meRes = await apiClient.getMe(10000);
          logAuthStage('backend_verification_completed', diagProvider);
          logAuthStage('passenger_identity_resolved', diagProvider, {
            isGuest: meRes.user.isGuest,
            authProvider: meRes.user.authProvider,
            hasFullName: Boolean(meRes.user.fullName),
            hasEmail: Boolean(meRes.user.email),
          });

          const desiredName = options?.optionalFullName?.trim();
          const desiredLang = (storedLang as LanguageCode | null) || languageRef.current;
          const needsProfilePatch =
            (desiredName && desiredName.length >= 2 && desiredName !== meRes.user.fullName) ||
            (desiredLang &&
              desiredLang !== meRes.user.preferredLanguage &&
              meRes.user.preferredLanguage === 'en');

          if (needsProfilePatch) {
            try {
              const prefRes = await apiClient.updatePreferences({
                ...(desiredName && desiredName.length >= 2 ? { fullName: desiredName } : {}),
                ...(desiredLang ? { preferredLanguage: desiredLang } : {}),
              });
              meRes = { user: prefRes.user };
            } catch {
              // Best-effort profile sync on first login
            }
          }

          const prevUid = activeUserIdRef.current;
          if (prevUid && prevUid !== meRes.user.id) {
            await offlineStore.clearUserCache(prevUid);
          }
          await offlineStore.clearOtherUserCaches(meRes.user.id);
          try {
            await AsyncStorage.setItem(STORAGE_AUTH_MODE_KEY, 'clerk');
            await writeSecureToken(activeToken);
            await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(meRes.user));
            logAuthStage('session_persisted', diagProvider, { mode: 'clerk' });
          } catch (persistErr) {
            logAuthStage('auth_failed', diagProvider, {
              category: 'session_persistence_failure',
              detail: persistErr instanceof Error ? persistErr.message : 'storage write failed',
            });
            throw persistErr;
          }

          const resolvedLang =
            (storedLang as LanguageCode | null) || meRes.user.preferredLanguage || 'en';
          setIsOnline(true);
          setHydrationError(null);
          setToken(activeToken);
          setUser(meRes.user);
          setLanguageState(resolvedLang);
          setI18nLanguage(resolvedLang);
          setIsHydrating(false);
          logAuthStage('auth_context_updated', diagProvider, {
            authenticated: true,
            isGuest: meRes.user.isGuest,
          });

          // Hydrate & refresh downstream resources non-blocking so entering Home never stalls or rolls back auth
          void (async () => {
            await hydrateOfflineSnapshot(meRes.user.id).catch(() => {});
            await flushPendingOfflineActions().catch(() => {});
            await Promise.allSettled([refreshBookings(), refreshNotifications(), refreshClock()]);
          })();
        } catch (err) {
          setIsHydrating(false);
          const { category, code } = classifyAuthFailure(err);
          logAuthStage('auth_failed', diagProvider, {
            category,
            code,
          });
          if (isInteractive) {
            apiClient.setTokenProvider(null);
            realtimeClient.setTokenProvider(null);
            apiClient.setToken(null);
            authModeRef.current = prevMode;
            await clerkRef.current.signOut();
            throw err;
          }
          if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
            throw err;
          }
          setIsOnline(false);
        } finally {
          clerkSyncInFlightRef.current = false;
          clerkSyncPromiseRef.current = null;
        }
      };

      const promise = runSync();
      clerkSyncPromiseRef.current = promise;
      await promise;
    },
    [
      flushPendingOfflineActions,
      hydrateOfflineSnapshot,
      refreshBookings,
      refreshClock,
      refreshNotifications,
    ]
  );

  const requestClerkEmailOtp = useCallback(async (email: string) => {
    await clerkRef.current.requestEmailOtp(email);
  }, []);

  const verifyClerkEmailOtp = useCallback(
    async (payload: { code: string; fullName?: string }) => {
      interactiveClerkAuthRef.current = true;
      try {
        const { token: freshToken } = await clerkRef.current.verifyEmailOtp(payload);
        await syncClerkSessionWithBackend({
          explicitToken: freshToken,
          optionalFullName: payload.fullName,
          isInteractive: true,
        });
      } finally {
        interactiveClerkAuthRef.current = false;
      }
    },
    [syncClerkSessionWithBackend]
  );

  const signInWithClerkGoogle = useCallback(async (): Promise<{ cancelled: boolean }> => {
    interactiveClerkAuthRef.current = true;
    try {
      const res = await clerkRef.current.signInWithGoogle();
      if (res.cancelled) {
        return { cancelled: true };
      }
      await syncClerkSessionWithBackend({
        explicitToken: res.token,
        isInteractive: true,
      });
      return { cancelled: false };
    } finally {
      interactiveClerkAuthRef.current = false;
    }
  }, [syncClerkSessionWithBackend]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const res = await apiClient.login(email, password);
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession]
  );

  const register = useCallback(
    async (payload: {
      email: string;
      password: string;
      fullName: string;
      phone?: string;
      preferredLanguage?: LanguageCode;
    }) => {
      const res = await apiClient.register(payload);
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession]
  );

  const requestPhoneOtp = useCallback(async (phone: string) => {
    return apiClient.requestPhoneOtp(phone);
  }, []);

  const verifyPhoneOtp = useCallback(
    async (payload: { phone: string; otp: string; fullName?: string }) => {
      const res = await apiClient.verifyPhoneOtp({
        ...payload,
        preferredLanguage: language,
      });
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession, language]
  );

  const authenticateWithFirebasePhoneToken = useCallback(
    async (idToken: string, fullName?: string) => {
      const res = await apiClient.authenticateWithFirebasePhone({
        idToken,
        fullName,
        preferredLanguage: language,
      });
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession, language]
  );

  const requestEmailOtp = useCallback(async (email: string) => {
    return apiClient.requestEmailOtp(email);
  }, []);

  const verifyEmailOtp = useCallback(
    async (payload: { email: string; otp: string; fullName?: string }) => {
      const res = await apiClient.verifyEmailOtp({
        ...payload,
        preferredLanguage: language,
      });
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession, language]
  );

  const authenticateWithGoogleToken = useCallback(
    async (idToken: string) => {
      const res = await apiClient.authenticateWithGoogle({
        idToken,
        preferredLanguage: language,
      });
      await applyAuthSession(res.token, res.user, 'legacy');
    },
    [applyAuthSession, language]
  );

  const continueAsGuest = useCallback(
    async (fullName?: string, lang?: LanguageCode) => {
      apiClient.setTokenProvider(null);
      realtimeClient.setTokenProvider(null);
      if (clerkRef.current.isSignedIn) {
        await clerkRef.current.signOut();
      }
      const res = await apiClient.guestSession(fullName, lang ?? language);
      await applyAuthSession(res.token, res.user, 'guest');
    },
    [applyAuthSession, language]
  );

  const signOut = useCallback(async () => {
    const prevUid = activeUserIdRef.current;
    await unregisterFcmTokenOnLogout(apiClient);
    authModeRef.current = null;
    wasClerkSignedInRef.current = false;
    setPushDeviceSynced(false);
    setPushServerStatus(null);
    setPendingPushTap(null);
    realtimeClient.setTokenProvider(null);
    realtimeClient.disconnect();
    apiClient.setTokenProvider(null);
    apiClient.setToken(null);
    await clerkRef.current.signOut();
    await signOutFirebaseSilently();
    await signOutGoogleSilently();
    await clearSecureToken();
    await AsyncStorage.removeItem(STORAGE_AUTH_MODE_KEY);
    await AsyncStorage.removeItem(STORAGE_USER_KEY);
    if (prevUid) {
      await offlineStore.clearUserCache(prevUid);
    }
    setToken(null);
    setUser(null);
    setBookings([]);
    notificationsRef.current = [];
    setNotifications([]);
    setNotificationsLoading(false);
    setNotificationsError(null);
    setBannerNotification(null);
    seenBannerIds.current.clear();
    setSimulationBySchedule({});
    setSimulationByRun({});
    setSimulationClock(null);
    setOrchestrationByBooking({});
    setRecoveryByBooking({});
    setLastSyncedAt(null);
    setPendingOfflineActionsCount(0);
    setUnreadCount(0);
    setSelectedBookingId(null);
    setJustBoardedBookingId(null);
    prevBookingStatesRef.current.clear();
    hasHydratedBookingsRef.current = false;
  }, []);

  // Reconcile Clerk session restoration & sign-out cleanly while preserving offline tickets & Guest mode
  useEffect(() => {
    if (!clerk.clerkEnabled || !clerk.isLoaded) return;

    if (clerk.isSignedIn) {
      wasClerkSignedInRef.current = true;
      if (authModeRef.current === 'guest' || interactiveClerkAuthRef.current) {
        return;
      }
      void syncClerkSessionWithBackend().catch((err) => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
          void signOut();
        }
      });
      return;
    }

    if (authModeRef.current === 'clerk') {
      if (wasClerkSignedInRef.current) {
        wasClerkSignedInRef.current = false;
        void signOut();
      } else {
        void (async () => {
          try {
            await apiClient.getStations(3000);
            await signOut();
          } catch {
            setIsOnline(false);
          } finally {
            setIsHydrating(false);
          }
        })();
      }
    }
  }, [clerk.clerkEnabled, clerk.isLoaded, clerk.isSignedIn, clerk.clerkUserId, signOut, syncClerkSessionWithBackend]);

  const handlingUnauthorizedRef = useRef(false);
  useEffect(() => {
    handlingUnauthorizedRef.current = false;
  }, [token]);

  useEffect(() => {
    apiClient.setUnauthorizedHandler(() => {
      if (handlingUnauthorizedRef.current) return;
      handlingUnauthorizedRef.current = true;
      void signOut();
    });
    return () => apiClient.setUnauthorizedHandler(null);
  }, [signOut]);

  const setLanguage = useCallback(
    async (lang: LanguageCode) => {
      setLanguageState(lang);
      setI18nLanguage(lang);
      await AsyncStorage.setItem(STORAGE_LANG_KEY, lang);
      if (token) {
        try {
          const res = await apiClient.updatePreferences({ preferredLanguage: lang });
          setUser(res.user);
          await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(res.user));
        } catch {
          // local pref saved
        }
      }
    },
    [token]
  );

  const updatePreferences = useCallback(
    async (payload: {
      fullName?: string;
      phone?: string;
      preferredLanguage?: LanguageCode;
      notificationPrefs?: Partial<NotificationPrefs>;
      accessibilityPrefs?: Partial<AccessibilityPrefs>;
    }) => {
      try {
        const res = await apiClient.updatePreferences(payload);
        setIsOnline(true);
        setUser(res.user);
        await AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(res.user));
      } catch (err) {
        if (activeUserIdRef.current && !(err instanceof ApiError && err.status && err.status < 500)) {
          const nextQueue = await offlineStore.enqueueSafeMutation(
            activeUserIdRef.current,
            'UPDATE_PREFERENCES',
            payload as Record<string, unknown>
          );
          setPendingOfflineActionsCount(nextQueue.length);
          setIsOnline(false);
          setUser((prev) => {
            if (!prev) return prev;
            const merged: UserProfile = {
              ...prev,
              ...(payload.fullName !== undefined ? { fullName: payload.fullName } : {}),
              ...(payload.phone !== undefined ? { phone: payload.phone } : {}),
              ...(payload.preferredLanguage ? { preferredLanguage: payload.preferredLanguage } : {}),
              notificationPrefs: payload.notificationPrefs
                ? { ...prev.notificationPrefs, ...payload.notificationPrefs }
                : prev.notificationPrefs,
              accessibilityPrefs: payload.accessibilityPrefs
                ? { ...prev.accessibilityPrefs, ...payload.accessibilityPrefs }
                : prev.accessibilityPrefs,
            };
            void AsyncStorage.setItem(STORAGE_USER_KEY, JSON.stringify(merged));
            return merged;
          });
        } else {
          throw err;
        }
      }
      if (payload.preferredLanguage) {
        setLanguageState(payload.preferredLanguage);
        setI18nLanguage(payload.preferredLanguage);
        await AsyncStorage.setItem(STORAGE_LANG_KEY, payload.preferredLanguage);
      }
    },
    []
  );

  const updateCheckpoint = useCallback(
    async (
      bookingId: string,
      checkpoint: Exclude<PassengerCheckpoint, 'NONE'>
    ): Promise<JourneyOrchestrationSnapshot | null> => {
      try {
        const res = await apiClient.updateBookingCheckpoint(bookingId, checkpoint);
        setIsOnline(true);
        setOrchestrationByBooking((prev) => ({ ...prev, [bookingId]: res.orchestration }));
        if (activeUserIdRef.current) {
          await offlineStore.saveOrchestrationSnapshot(
            activeUserIdRef.current,
            bookingId,
            res.orchestration
          );
        }
        void refreshBookings();
        return res.orchestration;
      } catch (err) {
        if (activeUserIdRef.current && !(err instanceof ApiError && err.status && err.status < 500)) {
          const q = await offlineStore.enqueueSafeMutation(
            activeUserIdRef.current,
            'UPDATE_CHECKPOINT',
            { bookingId, checkpoint }
          );
          setPendingOfflineActionsCount(q.length);
          setIsOnline(false);
          const existing = orchestrationRef.current[bookingId];
          if (existing) {
            const optimistic = { ...existing, currentCheckpoint: checkpoint };
            setOrchestrationByBooking((prev) => ({ ...prev, [bookingId]: optimistic }));
            return optimistic;
          }
        }
        return orchestrationRef.current[bookingId] ?? null;
      }
    },
    [refreshBookings]
  );

  const acknowledgeRecommendation = useCallback(
    async (recommendationId: string, bookingId: string) => {
      try {
        await apiClient.acknowledgeRecommendation(recommendationId);
        setIsOnline(true);
        await refreshOrchestration(bookingId);
      } catch (err) {
        if (activeUserIdRef.current && !(err instanceof ApiError && err.status && err.status < 500)) {
          const q = await offlineStore.enqueueSafeMutation(
            activeUserIdRef.current,
            'ACKNOWLEDGE_RECOMMENDATION',
            { recommendationId }
          );
          setPendingOfflineActionsCount(q.length);
          setIsOnline(false);
        }
      }
    },
    [refreshOrchestration]
  );

  const acceptRecoveryOffer = useCallback(
    async (offerId: string): Promise<BookingDetail | null> => {
      const res = await apiClient.acceptRecoveryOffer(offerId);
      await Promise.all([refreshBookings(), refreshNotifications()]);
      if (res.replacementBooking) {
        setSelectedBookingId(res.replacementBooking.id);
      }
      return res.replacementBooking;
    },
    [refreshBookings, refreshNotifications]
  );

  const requestRecoveryAssistance = useCallback(
    async (offerId: string, bookingId: string, note?: string) => {
      await apiClient.requestRecoveryAssistance(offerId, note);
      await Promise.all([refreshRecovery(bookingId), refreshBookings()]);
    },
    [refreshBookings, refreshRecovery]
  );

  const createShareLink = useCallback(
    (bookingId: string, expiresInHours = 6, label?: string) =>
      apiClient.createShareLink(bookingId, expiresInHours, label),
    []
  );

  const listShareLinks = useCallback(
    async (bookingId: string) => {
      const res = await apiClient.listShareLinks(bookingId);
      return res.shareLinks;
    },
    []
  );

  const revokeShareLink = useCallback(async (shareLinkId: string) => {
    await apiClient.revokeShareLink(shareLinkId);
  }, []);

  const markNotificationRead = useCallback(async (id: string) => {
    const result = markNotificationReadInList(notificationsRef.current, id);
    if (result.changed) {
      notificationsRef.current = result.notifications;
      setNotifications(result.notifications);
      setUnreadCount(result.unreadCount);
      if (activeUserIdRef.current) {
        void offlineStore.saveNotifications(
          activeUserIdRef.current,
          result.notifications,
          result.unreadCount
        );
      }
    }
    try {
      await apiClient.markNotificationRead(id);
    } catch (err) {
      if (
        activeUserIdRef.current &&
        !(err instanceof ApiError && err.status && err.status < 500 && err.status !== 408 && err.status !== 429)
      ) {
        const q = await offlineStore.enqueueSafeMutation(
          activeUserIdRef.current,
          'MARK_NOTIFICATION_READ',
          { notificationId: id }
        );
        setPendingOfflineActionsCount(q.length);
        setIsOnline(false);
      }
    }
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    const result = markAllNotificationsReadInList(notificationsRef.current);
    notificationsRef.current = result.notifications;
    setNotifications(result.notifications);
    setUnreadCount(0);
    if (activeUserIdRef.current) {
      void offlineStore.saveNotifications(activeUserIdRef.current, result.notifications, 0);
    }
    try {
      await apiClient.markAllNotificationsRead();
    } catch (err) {
      if (
        activeUserIdRef.current &&
        !(err instanceof ApiError && err.status && err.status < 500 && err.status !== 408 && err.status !== 429)
      ) {
        const q = await offlineStore.enqueueSafeMutation(
          activeUserIdRef.current,
          'MARK_ALL_NOTIFICATIONS_READ',
          {}
        );
        setPendingOfflineActionsCount(q.length);
        setIsOnline(false);
      }
    }
  }, []);

  const addRecentSearch = useCallback(async (search: RecentSearch) => {
    setRecentSearches((prev) => {
      const filtered = prev.filter(
        (s) => !(s.fromCode === search.fromCode && s.toCode === search.toCode)
      );
      const updated = [search, ...filtered].slice(0, 5);
      void AsyncStorage.setItem(STORAGE_RECENT_SEARCHES_KEY, JSON.stringify(updated));
      return updated;
    });
  }, []);

  const activeBooking = useMemo(() => {
    const primaryActive = selectPrimaryActiveBooking(bookings, selectedBookingId);
    if (primaryActive) return primaryActive;
    if (selectedBookingId) {
      const selectedNonCancelled = bookings.find(
        (b) => b.id === selectedBookingId && !isBookingCancelled(b)
      );
      if (selectedNonCancelled) return selectedNonCancelled;
    }
    return bookings.find(isBookingCompleted) ?? null;
  }, [bookings, selectedBookingId]);

  const freshness = useMemo(
    () => evaluateDataFreshness(lastSyncedAt, isOnline),
    [lastSyncedAt, isOnline]
  );

  const localizedFreshnessLabel = useMemo(
    () => formatDataFreshnessLabel(lastSyncedAt, isOnline, language, i18n.t.bind(i18n)),
    [lastSyncedAt, isOnline, language]
  );

  const clearJustBoarded = useCallback(() => setJustBoardedBookingId(null), []);
  const clearPendingPushTap = useCallback(() => setPendingPushTap(null), []);
  const dismissBanner = useCallback(() => setBannerNotification(null), []);

  const value = useMemo<AppContextValue>(
    () => ({
      isHydrating,
      hydrationError,
      retryHydration,
      token,
      user,
      language,
      stations,
      bookings,
      activeBooking,
      selectedBookingId,
      setSelectedBookingId,
      justBoardedBookingId,
      clearJustBoarded,
      simulationBySchedule,
      simulationByRun,
      simulationClock,
      notifications,
      unreadCount,
      notificationsLoading,
      notificationsError,
      recentSearches,
      isRealtimeConnected,
      isOnline,
      isStaleData: freshness.isStale,
      lastSyncedAt,
      dataFreshnessLabel: localizedFreshnessLabel,
      pendingOfflineActionsCount,
      orchestrationByBooking,
      recoveryByBooking,
      bannerNotification,
      dismissBanner,
      signIn,
      register,
      requestPhoneOtp,
      verifyPhoneOtp,
      authenticateWithFirebasePhoneToken,
      requestEmailOtp,
      verifyEmailOtp,
      authenticateWithGoogleToken,
      clerkEnabled: clerk.clerkEnabled,
      requestClerkEmailOtp,
      verifyClerkEmailOtp,
      signInWithClerkGoogle,
      continueAsGuest,
      signOut,
      setLanguage,
      updatePreferences,
      refreshBookings,
      refreshNotifications,
      refreshSimulation,
      refreshClock,
      refreshOrchestration,
      updateCheckpoint,
      acknowledgeRecommendation,
      refreshRecovery,
      acceptRecoveryOffer,
      requestRecoveryAssistance,
      createShareLink,
      listShareLinks,
      revokeShareLink,
      markNotificationRead,
      markAllNotificationsRead,
      addRecentSearch,
      notificationPermission,
      locationPermission,
      pushDeviceSynced,
      pushServerStatus,
      pendingPushTap,
      clearPendingPushTap,
      refreshDevicePermissions,
      requestDeviceNotificationPermission,
      requestDeviceLocationPermission,
      syncPushDeviceRegistration,
    }),
    [
      isHydrating,
      hydrationError,
      retryHydration,
      token,
      user,
      language,
      stations,
      bookings,
      activeBooking,
      selectedBookingId,
      justBoardedBookingId,
      clearJustBoarded,
      simulationBySchedule,
      simulationByRun,
      simulationClock,
      notifications,
      unreadCount,
      notificationsLoading,
      notificationsError,
      recentSearches,
      isRealtimeConnected,
      isOnline,
      freshness.isStale,
      lastSyncedAt,
      localizedFreshnessLabel,
      pendingOfflineActionsCount,
      orchestrationByBooking,
      recoveryByBooking,
      bannerNotification,
      dismissBanner,
      signIn,
      register,
      requestPhoneOtp,
      verifyPhoneOtp,
      authenticateWithFirebasePhoneToken,
      requestEmailOtp,
      verifyEmailOtp,
      authenticateWithGoogleToken,
      clerk.clerkEnabled,
      requestClerkEmailOtp,
      verifyClerkEmailOtp,
      signInWithClerkGoogle,
      continueAsGuest,
      signOut,
      setLanguage,
      updatePreferences,
      refreshBookings,
      refreshNotifications,
      refreshSimulation,
      refreshClock,
      refreshOrchestration,
      updateCheckpoint,
      acknowledgeRecommendation,
      refreshRecovery,
      acceptRecoveryOffer,
      requestRecoveryAssistance,
      createShareLink,
      listShareLinks,
      revokeShareLink,
      markNotificationRead,
      markAllNotificationsRead,
      addRecentSearch,
      notificationPermission,
      locationPermission,
      pushDeviceSynced,
      pushServerStatus,
      pendingPushTap,
      clearPendingPushTap,
      refreshDevicePermissions,
      requestDeviceNotificationPermission,
      requestDeviceLocationPermission,
      syncPushDeviceRegistration,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
