export type FirebasePhoneErrorKey =
  | 'firebaseInvalidPhone'
  | 'firebaseInvalidCode'
  | 'firebaseCodeExpired'
  | 'firebaseTooManyRequests'
  | 'firebaseNetworkFailed'
  | 'firebaseProviderDisabled'
  | 'firebaseBillingNotEnabled'
  | 'firebaseVerificationCancelled'
  | 'firebaseAppCheckFailed'
  | 'genericAuthFailed';

export class FirebasePhoneAuthError extends Error {
  firebaseCode: string;
  translationKey: FirebasePhoneErrorKey;

  constructor(
    message: string,
    firebaseCode: string,
    translationKey: FirebasePhoneErrorKey
  ) {
    super(message);
    this.name = 'FirebasePhoneAuthError';
    this.firebaseCode = firebaseCode;
    this.translationKey = translationKey;
  }
}

export function normalizeFirebaseErrorCode(rawCode: string): string {
  const trimmed = rawCode.trim().toLowerCase().replace(/_/g, '-');
  if (!trimmed) return 'auth/unknown';
  if (trimmed.startsWith('auth/')) return trimmed;
  return `auth/${trimmed.replace(/^error-/, '')}`;
}

export function mapFirebaseAuthCode(code: string): FirebasePhoneErrorKey {
  switch (normalizeFirebaseErrorCode(code)) {
    case 'auth/invalid-phone-number':
    case 'auth/missing-phone-number':
      return 'firebaseInvalidPhone';
    case 'auth/invalid-verification-code':
    case 'auth/missing-verification-code':
      return 'firebaseInvalidCode';
    case 'auth/code-expired':
    case 'auth/session-expired':
    case 'auth/missing-verification-id':
      return 'firebaseCodeExpired';
    case 'auth/too-many-requests':
    case 'auth/quota-exceeded':
      return 'firebaseTooManyRequests';
    case 'auth/network-request-failed':
    case 'auth/timeout':
      return 'firebaseNetworkFailed';
    case 'auth/operation-not-allowed':
      return 'firebaseProviderDisabled';
    case 'auth/billing-not-enabled':
      return 'firebaseBillingNotEnabled';
    case 'auth/web-context-cancelled':
    case 'auth/user-cancelled':
      return 'firebaseVerificationCancelled';
    case 'auth/missing-client-identifier':
    case 'auth/app-not-authorized':
    case 'auth/captcha-check-failed':
    case 'auth/invalid-app-credential':
    case 'auth/app-not-verified':
      return 'firebaseAppCheckFailed';
    default:
      return 'genericAuthFailed';
  }
}
