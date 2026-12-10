import { DecodedIdToken } from 'firebase-admin/auth';
import { env } from '../../config/env';
import {
  FirebaseAdminConfigError,
  getFirebaseAdminRuntime,
} from '../../config/firebaseAdmin';

export interface VerifiedFirebasePhone {
  uid: string;
  phoneNumber: string;
  signInProvider: string;
}

export class FirebaseVerificationError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'FirebaseVerificationError';
    this.status = status;
    this.code = code;
  }
}

function getFirebaseRuntime() {
  try {
    const runtime = getFirebaseAdminRuntime();
    return {
      auth: runtime.auth,
      projectId: runtime.projectId,
      revocationCheckEnabled: runtime.hasServiceAccountCredentials,
    };
  } catch (err) {
    if (err instanceof FirebaseAdminConfigError) {
      throw new FirebaseVerificationError(err.message, err.status, err.code);
    }
    throw err;
  }
}

/** Reports Firebase phone verification configuration status without failing on unconfigured env. */
export function getFirebaseAuthStatus(): {
  enabled: boolean;
  projectId: string;
  revocationCheckEnabled: boolean;
} {
  try {
    const runtime = getFirebaseRuntime();
    return {
      enabled: true,
      projectId: runtime.projectId,
      revocationCheckEnabled: runtime.revocationCheckEnabled,
    };
  } catch {
    return {
      enabled: Boolean(env.firebaseProjectId.trim()),
      projectId: env.firebaseProjectId.trim(),
      revocationCheckEnabled: false,
    };
  }
}

function extractFirebaseErrorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return String((err as { code: unknown }).code);
  }
  return '';
}

/** Verifies a Firebase Phone Auth ID token via firebase-admin. */
export async function verifyFirebasePhoneIdToken(
  idToken: string
): Promise<VerifiedFirebasePhone> {
  const runtime = getFirebaseRuntime();

  let decoded: DecodedIdToken;
  try {
    decoded = await runtime.auth.verifyIdToken(idToken, runtime.revocationCheckEnabled);
  } catch (err) {
    const code = extractFirebaseErrorCode(err);
    if (code === 'auth/id-token-expired') {
      throw new FirebaseVerificationError(
        'Firebase authentication session expired. Please verify your phone number again.',
        401,
        'FIREBASE_TOKEN_EXPIRED'
      );
    }
    if (code === 'auth/id-token-revoked') {
      throw new FirebaseVerificationError(
        'Firebase authentication token has been revoked. Please sign in again.',
        401,
        'FIREBASE_TOKEN_REVOKED'
      );
    }
    throw new FirebaseVerificationError(
      'Invalid or unverifiable Firebase authentication token.',
      401,
      'FIREBASE_TOKEN_INVALID'
    );
  }

  const signInProvider = decoded.firebase?.sign_in_provider ?? '';
  if (signInProvider !== 'phone') {
    throw new FirebaseVerificationError(
      'Firebase token must originate from Phone Authentication.',
      401,
      'FIREBASE_PHONE_PROVIDER_REQUIRED'
    );
  }

  const phoneNumber = typeof decoded.phone_number === 'string' ? decoded.phone_number.trim() : '';
  if (!phoneNumber) {
    throw new FirebaseVerificationError(
      'Verified Firebase token does not contain a phone number.',
      401,
      'FIREBASE_PHONE_MISSING'
    );
  }

  return {
    uid: decoded.uid,
    phoneNumber,
    signInProvider,
  };
}
