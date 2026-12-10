import fs from 'node:fs';
import path from 'node:path';
import { App, cert, getApps, initializeApp, ServiceAccount } from 'firebase-admin/app';
import { Auth, getAuth } from 'firebase-admin/auth';
import { getMessaging, Messaging } from 'firebase-admin/messaging';
import { env } from './env';

export class FirebaseAdminConfigError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'FirebaseAdminConfigError';
    this.status = status;
    this.code = code;
  }
}

export interface FirebaseAdminRuntime {
  app: App;
  auth: Auth;
  messaging: Messaging | null;
  projectId: string;
  hasServiceAccountCredentials: boolean;
}

let cachedAdminRuntime: FirebaseAdminRuntime | null = null;

/**
 * Resolves Firebase Admin service-account credentials strictly from configured environment
 * variables (`FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_SERVICE_ACCOUNT_PATH`, or
 * `GOOGLE_APPLICATION_CREDENTIALS`). Never invents credentials.
 */
export function resolveFirebaseServiceAccount(): ServiceAccount | null {
  if (env.firebaseServiceAccountJson.trim()) {
    try {
      return JSON.parse(env.firebaseServiceAccountJson) as ServiceAccount;
    } catch {
      throw new FirebaseAdminConfigError(
        'Invalid FIREBASE_SERVICE_ACCOUNT_JSON configuration on server.',
        500,
        'FIREBASE_ADMIN_CONFIG_ERROR'
      );
    }
  }

  const configuredPath = env.firebaseServiceAccountPath.trim();
  if (configuredPath) {
    const resolvedPath = path.isAbsolute(configuredPath)
      ? configuredPath
      : path.resolve(__dirname, '../..', configuredPath);
    if (!fs.existsSync(resolvedPath)) {
      throw new FirebaseAdminConfigError(
        'Configured Firebase service account file was not found on server.',
        500,
        'FIREBASE_ADMIN_CONFIG_ERROR'
      );
    }
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf8');
      return JSON.parse(raw) as ServiceAccount;
    } catch {
      throw new FirebaseAdminConfigError(
        'Failed to parse configured Firebase service account file on server.',
        500,
        'FIREBASE_ADMIN_CONFIG_ERROR'
      );
    }
  }

  return null;
}

export function getFirebaseAdminRuntime(): FirebaseAdminRuntime {
  if (cachedAdminRuntime) {
    return cachedAdminRuntime;
  }

  const projectId = env.firebaseProjectId.trim();
  if (!projectId) {
    throw new FirebaseAdminConfigError(
      'Firebase project ID is not configured on the server.',
      503,
      'FIREBASE_NOT_CONFIGURED'
    );
  }

  const serviceAccount = resolveFirebaseServiceAccount();
  const appName = 'mahsr-connect-firebase-admin';
  const existing = getApps().find((a) => a.name === appName);

  const app =
    existing ??
    initializeApp(
      serviceAccount
        ? {
            credential: cert(serviceAccount),
            projectId: serviceAccount.projectId || projectId,
          }
        : {
            projectId,
          },
      appName
    );

  const hasServiceAccountCredentials = Boolean(serviceAccount);
  cachedAdminRuntime = {
    app,
    auth: getAuth(app),
    messaging: hasServiceAccountCredentials ? getMessaging(app) : null,
    projectId: serviceAccount?.projectId || projectId,
    hasServiceAccountCredentials,
  };
  return cachedAdminRuntime;
}

export function getFirebaseMessagingDiagnostics(): {
  fcmConfigured: boolean;
  projectId: string;
  reason: string | null;
} {
  try {
    const runtime = getFirebaseAdminRuntime();
    if (!runtime.hasServiceAccountCredentials || !runtime.messaging) {
      return {
        fcmConfigured: false,
        projectId: runtime.projectId,
        reason:
          'Missing FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_SERVICE_ACCOUNT_PATH / GOOGLE_APPLICATION_CREDENTIALS on backend for FCM HTTP v1 sending.',
      };
    }
    return {
      fcmConfigured: true,
      projectId: runtime.projectId,
      reason: null,
    };
  } catch (err) {
    return {
      fcmConfigured: false,
      projectId: env.firebaseProjectId.trim(),
      reason: err instanceof Error ? err.message : 'Firebase Admin configuration error.',
    };
  }
}

export function resetFirebaseAdminCacheForTests(): void {
  cachedAdminRuntime = null;
}
