import {
  getAuth,
  getIdToken,
  signInWithPhoneNumber,
  signOut as firebaseSignOut,
} from '@react-native-firebase/auth';
import {
  FirebasePhoneAuthError,
  FirebasePhoneErrorKey,
  mapFirebaseAuthCode,
  normalizeFirebaseErrorCode,
} from './firebaseAuthErrors';

export { FirebasePhoneAuthError, mapFirebaseAuthCode, normalizeFirebaseErrorCode };
export type { FirebasePhoneErrorKey };

export type PhoneConfirmationHandle = Awaited<ReturnType<typeof signInWithPhoneNumber>>;

const FIREBASE_AUTH_TIMEOUT_MS = 45000;

function extractFirebaseError(err: unknown): { code: string; message: string } {
  if (typeof err === 'object' && err !== null) {
    const rawCode = 'code' in err ? String((err as { code: unknown }).code) : 'auth/unknown';
    const code = normalizeFirebaseErrorCode(rawCode);
    const message =
      'message' in err ? String((err as { message: unknown }).message) : 'Firebase Auth error';
    return { code, message };
  }
  return { code: 'auth/unknown', message: 'Firebase Auth error' };
}

function withAuthTimeout<T>(promise: Promise<T>, timeoutMs = FIREBASE_AUTH_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new FirebasePhoneAuthError(
          'Firebase verification timed out. Please check your connection and try again.',
          'auth/timeout',
          'firebaseNetworkFailed'
        )
      );
    }, timeoutMs);

    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function sendFirebasePhoneOtp(
  phoneE164: string
): Promise<PhoneConfirmationHandle> {
  // Clear any prior Firebase client user so auto-verified state cleanly reflects this attempt only
  await signOutFirebaseSilently();
  try {
    const auth = getAuth();
    return await withAuthTimeout(signInWithPhoneNumber(auth, phoneE164));
  } catch (err) {
    if (err instanceof FirebasePhoneAuthError) {
      throw err;
    }
    const { code, message } = extractFirebaseError(err);
    throw new FirebasePhoneAuthError(message, code, mapFirebaseAuthCode(code));
  }
}

/**
 * Checks whether Android Play Services auto-verified the active phone session immediately
 * via onVerificationCompleted, returning a fresh Firebase ID token if signed in.
 */
export async function consumeAutoVerifiedFirebaseToken(): Promise<string | null> {
  try {
    const auth = getAuth();
    if (!auth.currentUser) {
      return null;
    }
    return await withAuthTimeout(getIdToken(auth.currentUser, true), 15000);
  } catch {
    return null;
  }
}

export async function verifyFirebasePhoneOtp(
  confirmation: PhoneConfirmationHandle,
  code: string
): Promise<string> {
  try {
    const auth = getAuth();
    const credential = await withAuthTimeout(confirmation.confirm(code));
    const verifiedUser = credential?.user ?? auth.currentUser;
    if (!verifiedUser) {
      throw new FirebasePhoneAuthError(
        'Firebase user session was not returned after verification.',
        'auth/null-user',
        'genericAuthFailed'
      );
    }
    return await withAuthTimeout(getIdToken(verifiedUser, true), 15000);
  } catch (err) {
    if (err instanceof FirebasePhoneAuthError) {
      throw err;
    }
    const { code: fbCode, message } = extractFirebaseError(err);
    throw new FirebasePhoneAuthError(message, fbCode, mapFirebaseAuthCode(fbCode));
  }
}

export async function signOutFirebaseSilently(): Promise<void> {
  try {
    const auth = getAuth();
    await firebaseSignOut(auth);
  } catch {
    // Ignore cleanup errors when signing out without an active Firebase session
  }
}
