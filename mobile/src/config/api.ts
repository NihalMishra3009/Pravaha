import Constants from 'expo-constants';
import { Platform } from 'react-native';

const PRODUCTION_BACKEND_URL = 'https://pravaha-production-92955e30.up.railway.app';
const isDevRuntime =
  typeof __DEV__ !== 'undefined' ? __DEV__ : process.env.NODE_ENV !== 'production';

function isLocalhostOrEmulatorUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?(\/|$)/i.test(url);
}

function normalizeUrl(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/\/+$/, '');
}

function resolveApiBaseUrl(): string {
  const envUrl = normalizeUrl(process.env.EXPO_PUBLIC_API_URL);
  if (envUrl.length > 0) {
    if (!isDevRuntime && isLocalhostOrEmulatorUrl(envUrl)) {
      throw new Error(
        `Invalid production EXPO_PUBLIC_API_URL (${envUrl}): localhost/emulator URLs are forbidden in release builds.`
      );
    }
    return envUrl;
  }

  if (!isDevRuntime) {
    return PRODUCTION_BACKEND_URL;
  }

  // Dev-only: auto-detect LAN host when running in Expo Go on physical iPhone / Android
  const hostUri =
    Constants.expoConfig?.hostUri ??
    (Constants as unknown as { manifest2?: { extra?: { expoClient?: { hostUri?: string } } } })
      .manifest2?.extra?.expoClient?.hostUri;

  if (hostUri) {
    const host = hostUri.split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return `http://${host}:4000`;
    }
  }

  if (Platform.OS === 'android') {
    return 'http://10.0.2.2:4000';
  }

  return 'http://localhost:4000';
}

function resolveWsBaseUrl(apiBaseUrl: string): string {
  const wsUrl = normalizeUrl(process.env.EXPO_PUBLIC_WS_URL);
  if (wsUrl.length > 0) {
    if (!isDevRuntime && isLocalhostOrEmulatorUrl(wsUrl)) {
      throw new Error(
        `Invalid production EXPO_PUBLIC_WS_URL (${wsUrl}): localhost/emulator URLs are forbidden in release builds.`
      );
    }
    return wsUrl;
  }

  return apiBaseUrl;
}

export const API_BASE_URL = resolveApiBaseUrl();
export const WS_BASE_URL = resolveWsBaseUrl(API_BASE_URL);
