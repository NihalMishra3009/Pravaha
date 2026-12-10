const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as { env?: Record<string, string | boolean | undefined> }).env : undefined;

const apiBaseUrl = String(metaEnv?.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');
const explicitWsUrl = String(metaEnv?.VITE_WS_URL ?? '').replace(/\/+$/, '');
const fallbackWsUrl =
  metaEnv?.PROD && typeof window !== 'undefined'
    ? window.location.origin
    : 'http://localhost:4000';

export const ENV = {
  apiBaseUrl,
  wsUrl: explicitWsUrl || apiBaseUrl || fallbackWsUrl,
};
