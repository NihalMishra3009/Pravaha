import { OAuth2Client, TokenPayload } from 'google-auth-library';
import { env } from '../../config/env';

export interface VerifiedGoogleIdentity {
  googleSub: string;
  email: string;
  emailVerified: boolean;
  fullName: string | null;
}

export class GoogleVerificationError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'GoogleVerificationError';
    this.status = status;
    this.code = code;
  }
}

const VALID_GOOGLE_ISSUERS = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);

let cachedClient: OAuth2Client | null = null;
function getOAuthClient(): OAuth2Client {
  if (!cachedClient) {
    cachedClient = new OAuth2Client();
  }
  return cachedClient;
}

export function getGoogleAuthStatus(): { enabled: boolean } {
  return { enabled: env.googleClientIds.length > 0 };
}

/**
 * Cryptographically verifies a Google ID token via Google's public JWKS,
 * checking issuer, configured OAuth client audience(s), expiration, and verified email.
 */
export async function verifyGoogleIdToken(
  idToken: string
): Promise<VerifiedGoogleIdentity> {
  if (env.googleClientIds.length === 0) {
    throw new GoogleVerificationError(
      'Google Sign-In is not configured on the server. Set GOOGLE_WEB_CLIENT_ID / GOOGLE_CLIENT_IDS.',
      503,
      'GOOGLE_AUTH_NOT_CONFIGURED'
    );
  }

  let payload: TokenPayload | undefined;
  try {
    const ticket = await getOAuthClient().verifyIdToken({
      idToken,
      audience: env.googleClientIds,
    });
    payload = ticket.getPayload();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('used too late') || msg.toLowerCase().includes('expired')) {
      throw new GoogleVerificationError(
        'Google authentication token expired. Please try signing in again.',
        401,
        'GOOGLE_TOKEN_EXPIRED'
      );
    }
    throw new GoogleVerificationError(
      'Invalid or unverifiable Google identity token.',
      401,
      'GOOGLE_TOKEN_INVALID'
    );
  }

  if (!payload || !payload.sub) {
    throw new GoogleVerificationError(
      'Google identity token is missing subject claim.',
      401,
      'GOOGLE_TOKEN_INVALID'
    );
  }

  if (!payload.iss || !VALID_GOOGLE_ISSUERS.has(payload.iss)) {
    throw new GoogleVerificationError(
      'Google identity token has an untrusted issuer.',
      401,
      'GOOGLE_TOKEN_INVALID'
    );
  }

  const audience = typeof payload.aud === 'string' ? payload.aud : '';
  if (!env.googleClientIds.includes(audience)) {
    throw new GoogleVerificationError(
      'Google identity token audience does not match this application.',
      401,
      'GOOGLE_TOKEN_INVALID'
    );
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email) {
    throw new GoogleVerificationError(
      'Google account did not share an email address.',
      401,
      'GOOGLE_EMAIL_MISSING'
    );
  }

  if (payload.email_verified !== true) {
    throw new GoogleVerificationError(
      'Google account email address is not verified.',
      401,
      'GOOGLE_EMAIL_UNVERIFIED'
    );
  }

  const fullName = typeof payload.name === 'string' && payload.name.trim().length >= 2
    ? payload.name.trim().slice(0, 120)
    : null;

  return {
    googleSub: payload.sub,
    email,
    emailVerified: true,
    fullName,
  };
}
