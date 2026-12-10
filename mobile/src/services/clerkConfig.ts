import { AuthFailureCategory } from './authDiagnostics';

export interface ClerkErrorDetails {
  code?: string;
  message?: string;
}

export class ClerkAuthFlowError extends Error {
  public readonly category: AuthFailureCategory;
  public readonly code?: string;

  constructor(message: string, category: AuthFailureCategory, code?: string) {
    super(message);
    this.name = 'ClerkAuthFlowError';
    this.category = category;
    this.code = code;
  }
}

export function resolveClerkPublishableKey(): string {
  return (process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY || '').trim();
}

export function isClerkMobileConfigured(): boolean {
  return resolveClerkPublishableKey().length > 0;
}

export function extractClerkErrorDetails(err: unknown): ClerkErrorDetails {
  if (err && typeof err === 'object' && 'errors' in err) {
    const errorsArr = (err as { errors?: unknown }).errors;
    if (Array.isArray(errorsArr) && errorsArr.length > 0) {
      const first = errorsArr[0] as {
        code?: unknown;
        message?: unknown;
        longMessage?: unknown;
      };
      const code = typeof first?.code === 'string' ? first.code : undefined;
      const longMsg = typeof first?.longMessage === 'string' ? first.longMessage.trim() : '';
      const shortMsg = typeof first?.message === 'string' ? first.message.trim() : '';
      return {
        code,
        message: longMsg || shortMsg || undefined,
      };
    }
  }
  if (err instanceof Error) {
    return {
      code:
        'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined,
      message: err.message || undefined,
    };
  }
  return {};
}

export function mapClerkErrorMessage(
  err: unknown,
  translate: (key: string) => string
): string {
  const { code, message } = extractClerkErrorDetails(err);
  switch (code) {
    case 'form_param_format_invalid':
      return translate('auth.errors.invalidEmail');
    case 'form_code_incorrect':
      return translate('auth.errors.firebaseInvalidCode');
    case 'verification_expired':
      return translate('auth.errors.otpExpired');
    case 'verification_failed':
      return translate('auth.errors.otpMaxAttempts');
    case 'too_many_requests':
      return translate('auth.errors.otpRateLimited');
    case 'oauth_access_denied':
      return translate('auth.errors.googleCancelled');
    default: {
      if (message && /network|fetch|timed out|offline|unreachable/i.test(message)) {
        return translate('auth.errors.firebaseNetworkFailed');
      }
      if (message && /cancel|dismiss/i.test(message)) {
        return translate('auth.errors.googleCancelled');
      }
      return message || translate('auth.errors.genericAuthFailed');
    }
  }
}
