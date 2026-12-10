import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { getNotificationPermissionState } from './devicePermissions';
import {
  extractTapPayload,
  persistPendingPushTap,
  RawPushTapPayload,
} from './notificationDeepLink';

export type AndroidChannelId =
  | 'booking_updates'
  | 'journey_alerts'
  | 'boarding_reminders'
  | 'service_disruptions';

export interface AndroidChannelDefinition {
  id: AndroidChannelId;
  name: string;
  description: string;
  importance: number; // Notifee AndroidImportance.HIGH = 4
  vibration: boolean;
  vibrationPattern?: number[];
  sound: string;
}

export const ANDROID_NOTIFICATION_CHANNELS: AndroidChannelDefinition[] = [
  {
    id: 'booking_updates',
    name: 'Booking Updates',
    description: 'Ticket confirmations, payment updates, and coach assignments.',
    importance: 4,
    vibration: true,
    sound: 'default',
  },
  {
    id: 'journey_alerts',
    name: 'Journey Alerts',
    description: 'Platform changes, train delays, and destination arrival updates.',
    importance: 4,
    vibration: true,
    sound: 'default',
  },
  {
    id: 'boarding_reminders',
    name: 'Boarding Reminders',
    description: 'Scheduled departure and boarding gate opening reminders.',
    importance: 4,
    vibration: true,
    sound: 'default',
  },
  {
    id: 'service_disruptions',
    name: 'Service Disruptions',
    description: 'Urgent cancellations, recovery offers, and payment failure alerts.',
    importance: 4,
    vibration: true,
    vibrationPattern: [300, 250, 200, 250],
    sound: 'default',
  },
];

interface FirebaseRemoteMessageLike {
  messageId?: string;
  notification?: { title?: string; body?: string };
  data?: Record<string, string>;
}

interface FirebaseMessagingInstance {
  getToken: () => Promise<string>;
  deleteToken: () => Promise<void>;
  onTokenRefresh: (cb: (token: string) => void) => () => void;
  onMessage: (cb: (msg: FirebaseRemoteMessageLike) => void | Promise<void>) => () => void;
  onNotificationOpenedApp: (cb: (msg: FirebaseRemoteMessageLike) => void) => () => void;
  getInitialNotification: () => Promise<FirebaseRemoteMessageLike | null>;
  setBackgroundMessageHandler: (
    handler: (msg: FirebaseRemoteMessageLike) => Promise<void>
  ) => void;
}

interface NotifeeModuleLike {
  getChannels: () => Promise<Array<{ id: string }>>;
  createChannel: (channel: Record<string, unknown>) => Promise<string>;
  displayNotification: (notification: Record<string, unknown>) => Promise<string>;
  onForegroundEvent: (
    cb: (event: { type: number; detail?: { notification?: { data?: Record<string, unknown> } } }) => void
  ) => () => void;
  onBackgroundEvent: (
    cb: (event: { type: number; detail?: { notification?: { data?: Record<string, unknown> } } }) => Promise<void>
  ) => void;
  getInitialNotification: () => Promise<{
    notification?: { data?: Record<string, unknown> };
  } | null>;
}

let backgroundHandlersRegistered = false;
let channelsInitialized = false;
const displayedNotificationIds = new Set<string>();

function loadFirebaseMessaging(): FirebaseMessagingInstance | null {
  if (Platform.OS === 'web') return null;
  try {
    const mod = require('@react-native-firebase/messaging') as {
      default?: () => FirebaseMessagingInstance;
      getMessaging?: () => FirebaseMessagingInstance;
    };
    if (typeof mod?.getMessaging === 'function') {
      return mod.getMessaging();
    }
    if (typeof mod?.default === 'function') {
      return mod.default();
    }
    return null;
  } catch (err) {
    console.warn('[PushMobile] Failed loading @react-native-firebase/messaging:', (err as Error).message);
    return null;
  }
}

function loadNotifeeModule(): NotifeeModuleLike | null {
  if (Platform.OS === 'web') return null;
  try {
    const mod = require('@notifee/react-native');
    return (mod?.default ?? mod) as NotifeeModuleLike;
  } catch {
    return null;
  }
}

export function resolveChannelIdFromPayload(
  data?: Record<string, unknown> | null
): AndroidChannelId {
  const raw = typeof data?.channelId === 'string' ? data.channelId.trim() : '';
  if (
    raw === 'booking_updates' ||
    raw === 'journey_alerts' ||
    raw === 'boarding_reminders' ||
    raw === 'service_disruptions'
  ) {
    return raw;
  }
  const eventType = typeof data?.eventType === 'string' ? data.eventType.trim() : '';
  switch (eventType) {
    case 'BOOKING_CONFIRMED':
    case 'BOOKING_CANCELLED':
    case 'PAYMENT_CONFIRMED':
    case 'COACH_UPDATED':
      return 'booking_updates';
    case 'DEPARTURE_REMINDER':
    case 'BOARDING_STARTED':
    case 'BOARDING_CLOSING_SOON':
    case 'PASSENGER_BOARDED':
      return 'boarding_reminders';
    case 'TRAIN_CANCELLED':
    case 'JOURNEY_DISRUPTION':
    case 'RECOVERY_OFFERED':
    case 'PAYMENT_FAILED':
      return 'service_disruptions';
    default:
      return 'journey_alerts';
  }
}

/**
 * Creates missing Android notification channels once without overwriting existing
 * user-customized OS channel preferences.
 */
export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const notifee = loadNotifeeModule();
  if (!notifee) return;

  try {
    const existing = await notifee.getChannels();
    const existingIds = new Set(existing.map((c) => c.id));
    for (const def of ANDROID_NOTIFICATION_CHANNELS) {
      if (existingIds.has(def.id)) continue;
      await notifee.createChannel({
        id: def.id,
        name: def.name,
        description: def.description,
        importance: def.importance,
        vibration: def.vibration,
        ...(def.vibrationPattern ? { vibrationPattern: def.vibrationPattern } : {}),
        sound: def.sound,
      });
    }
    channelsInitialized = true;
  } catch (err) {
    console.warn('[PushMobile] Channel init error:', (err as Error).message);
  }
}

export async function displayNativeAndroidNotification(params: {
  id?: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  if (Platform.OS === 'web') return;
  const notifee = loadNotifeeModule();
  if (!notifee) return;

  const dedupeId =
    params.id ||
    (typeof params.data?.notificationId === 'string' ? params.data.notificationId : undefined);
  if (dedupeId) {
    if (displayedNotificationIds.has(dedupeId)) {
      return;
    }
    displayedNotificationIds.add(dedupeId);
    if (displayedNotificationIds.size > 120) {
      const oldest = displayedNotificationIds.values().next().value;
      if (oldest) displayedNotificationIds.delete(oldest);
    }
  }

  if (!channelsInitialized) {
    await ensureAndroidNotificationChannels();
  }

  const channelId = resolveChannelIdFromPayload(params.data);
  const stringData: Record<string, string> = {};
  if (params.data) {
    for (const [k, v] of Object.entries(params.data)) {
      if (v !== undefined && v !== null) {
        stringData[k] = String(v);
      }
    }
  }

  await notifee.displayNotification({
    ...(dedupeId ? { id: dedupeId } : {}),
    title: params.title,
    body: params.body,
    data: stringData,
    android: {
      channelId,
      smallIcon: 'ic_stat_pravaha',
      largeIcon: 'ic_launcher',
      color: '#1935F1',
      importance: 4,
      showTimestamp: true,
      pressAction: {
        id: 'default',
        launchActivity: 'default',
      },
    },
  });
}

/**
 * Registers headless FCM + Notifee background handlers before React mounts (`index.ts`).
 * Android automatically displays FCM messages carrying a `notification` block while backgrounded
 * or closed, so background JS only renders `data-only` payloads to avoid duplicate tray items.
 */
export function registerBackgroundPushHandlers(): void {
  if (Platform.OS === 'web' || backgroundHandlersRegistered) return;
  backgroundHandlersRegistered = true;

  const messaging = loadFirebaseMessaging();
  if (messaging) {
    messaging.setBackgroundMessageHandler(async (remoteMessage) => {
      await ensureAndroidNotificationChannels();
      const hasSystemNotification = Boolean(
        remoteMessage.notification?.title || remoteMessage.notification?.body
      );
      if (hasSystemNotification) {
        return;
      }
      const title = remoteMessage.data?.title || 'PRAVAHA Journey Update';
      const body = remoteMessage.data?.body || 'Open PRAVAHA to view your journey update.';
      await displayNativeAndroidNotification({
        id: remoteMessage.data?.notificationId || remoteMessage.messageId,
        title,
        body,
        data: remoteMessage.data,
      });
    });
  }

  const notifee = loadNotifeeModule();
  if (notifee) {
    notifee.onBackgroundEvent(async ({ type, detail }) => {
      // Notifee EventType.PRESS = 1, ACTION_PRESS = 2
      if ((type === 1 || type === 2) && detail?.notification?.data) {
        const tapPayload = extractTapPayload(detail.notification.data);
        if (tapPayload) {
          await persistPendingPushTap(tapPayload);
        }
      }
    });
  }
}

export async function fetchFcmDeviceToken(): Promise<string | null> {
  const messaging = loadFirebaseMessaging();
  if (!messaging) return null;
  try {
    const token = await messaging.getToken();
    return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
  } catch (err) {
    console.warn('[PushMobile] FCM getToken failed:', (err as Error).message);
    return null;
  }
}

export async function syncFcmTokenWithBackend(api: {
  registerPushDevice: (payload: {
    fcmToken: string;
    platform: 'android' | 'ios' | 'web';
    appVersion?: string;
    deviceModel?: string;
    osVersion?: string;
    notificationsPermissionGranted?: boolean;
  }) => Promise<unknown>;
}): Promise<{ synced: boolean; permissionGranted: boolean; hasToken: boolean }> {
  if (Platform.OS === 'web') {
    return { synced: false, permissionGranted: false, hasToken: false };
  }

  await ensureAndroidNotificationChannels();
  const perm = await getNotificationPermissionState();
  const fcmToken = await fetchFcmDeviceToken();
  if (!fcmToken) {
    return {
      synced: false,
      permissionGranted: perm.status === 'granted',
      hasToken: false,
    };
  }

  try {
    await api.registerPushDevice({
      fcmToken,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      appVersion: Constants.expoConfig?.version || '1.0.0',
      deviceModel:
        typeof Platform.constants === 'object' && Platform.constants && 'Model' in Platform.constants
          ? String((Platform.constants as { Model?: unknown }).Model ?? '')
          : undefined,
      osVersion: String(Platform.Version),
      notificationsPermissionGranted: perm.status === 'granted',
    });
    console.info(
      '[PushMobile]',
      JSON.stringify({
        action: 'fcm_token_synced',
        permissionGranted: perm.status === 'granted',
        tokenLength: fcmToken.length,
      })
    );
    return {
      synced: true,
      permissionGranted: perm.status === 'granted',
      hasToken: true,
    };
  } catch (err) {
    console.warn('[PushMobile] Token sync failed:', (err as Error).message);
    return {
      synced: false,
      permissionGranted: perm.status === 'granted',
      hasToken: true,
    };
  }
}

export async function unregisterFcmTokenOnLogout(api: {
  unregisterPushDevice: (fcmToken?: string) => Promise<unknown>;
}): Promise<void> {
  if (Platform.OS === 'web') return;
  const fcmToken = await fetchFcmDeviceToken();
  try {
    await api.unregisterPushDevice(fcmToken ?? undefined);
  } catch {
    // Best-effort cleanup before local session wipe
  }
  const messaging = loadFirebaseMessaging();
  if (messaging) {
    await messaging.deleteToken().catch(() => {});
  }
}

export function subscribePushLifecycleListeners(params: {
  onTokenRefresh: (newToken: string) => void;
  onForegroundRemoteMessage: (msg: { notificationId?: string; bookingId?: string }) => void;
  onNotificationTap: (payload: RawPushTapPayload) => void;
}): () => void {
  if (Platform.OS === 'web') return () => {};
  const cleanups: Array<() => void> = [];

  const messaging = loadFirebaseMessaging();
  if (messaging) {
    cleanups.push(
      messaging.onTokenRefresh((token) => {
        if (token) params.onTokenRefresh(token);
      })
    );

    cleanups.push(
      messaging.onMessage(async (remoteMessage) => {
        const title =
          remoteMessage.notification?.title ||
          remoteMessage.data?.title ||
          'PRAVAHA Update';
        const body =
          remoteMessage.notification?.body ||
          remoteMessage.data?.body ||
          'You have a journey update.';

        await displayNativeAndroidNotification({
          id: remoteMessage.data?.notificationId || remoteMessage.messageId,
          title,
          body,
          data: remoteMessage.data,
        });

        params.onForegroundRemoteMessage({
          notificationId: remoteMessage.data?.notificationId,
          bookingId: remoteMessage.data?.bookingId,
        });
      })
    );

    cleanups.push(
      messaging.onNotificationOpenedApp((remoteMessage) => {
        const payload = extractTapPayload(remoteMessage.data);
        if (payload) {
          params.onNotificationTap(payload);
        }
      })
    );

    void messaging
      .getInitialNotification()
      .then((initial) => {
        const payload = extractTapPayload(initial?.data);
        if (payload) {
          params.onNotificationTap(payload);
        }
      })
      .catch(() => {});
  }

  const notifee = loadNotifeeModule();
  if (notifee) {
    cleanups.push(
      notifee.onForegroundEvent(({ type, detail }) => {
        if ((type === 1 || type === 2) && detail?.notification?.data) {
          const payload = extractTapPayload(detail.notification.data);
          if (payload) {
            params.onNotificationTap(payload);
          }
        }
      })
    );

    void notifee
      .getInitialNotification()
      .then((initial) => {
        const payload = extractTapPayload(initial?.notification?.data);
        if (payload) {
          params.onNotificationTap(payload);
        }
      })
      .catch(() => {});
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    }
  };
}
