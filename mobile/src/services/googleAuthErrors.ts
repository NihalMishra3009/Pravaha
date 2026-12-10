export type GoogleSignInErrorKey =
  | 'googleNotConfigured'
  | 'googleCancelled'
  | 'googlePlayServices'
  | 'googleInProgress'
  | 'googleFailed';

export class GoogleSignInClientError extends Error {
  errorKey: GoogleSignInErrorKey;
  code: string;

  constructor(message: string, code: string, errorKey: GoogleSignInErrorKey) {
    super(message);
    this.name = 'GoogleSignInClientError';
    this.code = code;
    this.errorKey = errorKey;
  }
}

export function resolveGoogleWebClientId(): string {
  return (process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || '').trim();
}
