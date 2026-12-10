import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Linking, PermissionsAndroid, Platform } from 'react-native';

export type PermissionGrantStatus = 'granted' | 'denied' | 'undetermined' | 'unavailable';

export interface DevicePermissionState {
  status: PermissionGrantStatus;
  canAskAgain: boolean;
}

const NOTIF_ONBOARDING_SEEN_KEY = '@pravaha/notif_onboarding_seen_v1';
const LOCATION_ONBOARDING_SEEN_KEY = '@pravaha/location_onboarding_seen_v1';

interface NotifeeLike {
  getNotificationSettings: () => Promise<{ authorizationStatus?: number }>;
  requestPermission: () => Promise<{ authorizationStatus?: number }>;
  openNotificationSettings?: (channelId?: string) => Promise<void>;
}

function loadNotifee(): NotifeeLike | null {
  try {
    const mod = require('@notifee/react-native');
    return (mod?.default ?? mod) as NotifeeLike;
  } catch {
    return null;
  }
}

export async function getNotificationPermissionState(): Promise<DevicePermissionState> {
  if (Platform.OS === 'web') {
    return { status: 'unavailable', canAskAgain: false };
  }

  const notifee = loadNotifee();
  if (Platform.OS === 'android') {
    const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version) || 0;
    if (apiLevel >= 33) {
      const granted = await PermissionsAndroid.check(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      ).catch(() => false);
      if (granted) {
        return { status: 'granted', canAskAgain: true };
      }
      if (notifee) {
        const settings = await notifee.getNotificationSettings().catch(() => null);
        // Notifee AuthorizationStatus: 0 = DENIED, 1 = AUTHORIZED, 2 = PROVISIONAL, -1 = NOT_DETERMINED
        if (settings?.authorizationStatus === 1 || settings?.authorizationStatus === 2) {
          return { status: 'granted', canAskAgain: true };
        }
      }
      const seen = await AsyncStorage.getItem(NOTIF_ONBOARDING_SEEN_KEY).catch(() => null);
      return {
        status: seen === 'denied' ? 'denied' : 'undetermined',
        canAskAgain: seen !== 'never_ask_again',
      };
    }

    if (notifee) {
      const settings = await notifee.getNotificationSettings().catch(() => null);
      if (settings?.authorizationStatus === 0) {
        return { status: 'denied', canAskAgain: false };
      }
    }
    return { status: 'granted', canAskAgain: true };
  }

  if (notifee) {
    const settings = await notifee.getNotificationSettings().catch(() => null);
    if (settings?.authorizationStatus === 1 || settings?.authorizationStatus === 2) {
      return { status: 'granted', canAskAgain: true };
    }
    if (settings?.authorizationStatus === 0) {
      return { status: 'denied', canAskAgain: false };
    }
  }
  return { status: 'undetermined', canAskAgain: true };
}

export async function requestNotificationPermission(): Promise<DevicePermissionState> {
  if (Platform.OS === 'web') {
    return { status: 'unavailable', canAskAgain: false };
  }

  if (Platform.OS === 'android') {
    const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version) || 0;
    if (apiLevel >= 33) {
      const result = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      );
      if (result === PermissionsAndroid.RESULTS.GRANTED) {
        await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'granted').catch(() => {});
        return { status: 'granted', canAskAgain: true };
      }
      if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
        await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'never_ask_again').catch(() => {});
        return { status: 'denied', canAskAgain: false };
      }
      await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'denied').catch(() => {});
      return { status: 'denied', canAskAgain: true };
    }
  }

  const notifee = loadNotifee();
  if (notifee) {
    const res = await notifee.requestPermission().catch(() => ({ authorizationStatus: 0 }));
    if (res.authorizationStatus === 1 || res.authorizationStatus === 2) {
      await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'granted').catch(() => {});
      return { status: 'granted', canAskAgain: true };
    }
    await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'denied').catch(() => {});
    return { status: 'denied', canAskAgain: false };
  }
  return { status: 'unavailable', canAskAgain: false };
}

export async function hasCompletedNotificationOnboarding(): Promise<boolean> {
  const val = await AsyncStorage.getItem(NOTIF_ONBOARDING_SEEN_KEY).catch(() => null);
  return val !== null;
}

export async function markNotificationOnboardingSkipped(): Promise<void> {
  await AsyncStorage.setItem(NOTIF_ONBOARDING_SEEN_KEY, 'skipped').catch(() => {});
}

export async function openSystemNotificationSettings(): Promise<void> {
  const notifee = loadNotifee();
  if (Platform.OS === 'android' && notifee?.openNotificationSettings) {
    try {
      await notifee.openNotificationSettings();
      return;
    } catch {
      // Fallback to Linking.openSettings
    }
  }
  await Linking.openSettings();
}

export async function getLocationPermissionState(): Promise<DevicePermissionState> {
  if (Platform.OS === 'web') {
    return { status: 'unavailable', canAskAgain: false };
  }
  try {
    const res = await Location.getForegroundPermissionsAsync();
    if (res.granted) {
      return { status: 'granted', canAskAgain: true };
    }
    return {
      status: res.status === Location.PermissionStatus.UNDETERMINED ? 'undetermined' : 'denied',
      canAskAgain: res.canAskAgain,
    };
  } catch {
    return { status: 'unavailable', canAskAgain: false };
  }
}

export async function requestForegroundLocationPermission(): Promise<DevicePermissionState> {
  if (Platform.OS === 'web') {
    return { status: 'unavailable', canAskAgain: false };
  }
  try {
    const res = await Location.requestForegroundPermissionsAsync();
    await AsyncStorage.setItem(
      LOCATION_ONBOARDING_SEEN_KEY,
      res.granted ? 'granted' : res.canAskAgain ? 'denied' : 'never_ask_again'
    ).catch(() => {});
    return {
      status: res.granted ? 'granted' : 'denied',
      canAskAgain: res.canAskAgain,
    };
  } catch {
    return { status: 'denied', canAskAgain: false };
  }
}

export async function hasSeenLocationOnboarding(): Promise<boolean> {
  const val = await AsyncStorage.getItem(LOCATION_ONBOARDING_SEEN_KEY).catch(() => null);
  return val !== null;
}

export async function markLocationOnboardingSkipped(): Promise<void> {
  await AsyncStorage.setItem(LOCATION_ONBOARDING_SEEN_KEY, 'skipped').catch(() => {});
}

export async function openSystemAppSettings(): Promise<void> {
  await Linking.openSettings();
}
