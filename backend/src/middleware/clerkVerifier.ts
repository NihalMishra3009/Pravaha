import { ClerkClient, createClerkClient, verifyToken } from '@clerk/backend';
import { env } from '../config/env';
import { query } from '../db/pool';

export interface ResolvedAuthIdentity {
  userId: string;
  role: 'PASSENGER' | 'OPERATIONS_ADMIN';
  isGuest: boolean;
}

export interface ClerkUserProfile {
  clerkUserId: string;
  verifiedEmail: string | null;
  verifiedPhone: string | null;
  fullName: string | null;
  authProvider: 'email' | 'google' | 'phone';
}

export interface ClerkAdapter {
  isConfigured: () => boolean;
  verifyJwt: (token: string) => Promise<{ sub: string }>;
  fetchUserProfile: (clerkUserId: string) => Promise<ClerkUserProfile>;
}

let cachedClient: ClerkClient | null = null;
function getClerkClient(): ClerkClient {
  if (!env.clerkSecretKey) {
    throw new Error('CLERK_SECRET_KEY is required to retrieve verified Clerk user attributes.');
  }
  if (!cachedClient) {
    cachedClient = createClerkClient({ secretKey: env.clerkSecretKey });
  }
  return cachedClient;
}

export interface ClerkVerifyConfig {
  secretKey?: string;
  jwtKey?: string;
  issuer?: string;
  audience?: string[];
  authorizedParties?: string[];
}

/**
 * Cryptographically verifies a Clerk session JWT using @clerk/backend and enforces
 * configured issuer, audience (required if configured, even when aud claim is absent),
 * authorized parties, signature, expiration, and subject.
 */
export async function verifyClerkJwtWithOptions(
  token: string,
  config: ClerkVerifyConfig
): Promise<{ sub: string }> {
  const expectedAudiences = (config.audience ?? []).map((a) => a.trim()).filter(Boolean);
  const expectedAuthorizedParties = (config.authorizedParties ?? [])
    .map((a) => a.trim())
    .filter(Boolean);
  const expectedIssuer = config.issuer?.trim().replace(/\/+$/, '') || undefined;

  const claims = await verifyToken(token, {
    secretKey: config.secretKey || undefined,
    jwtKey: config.jwtKey || undefined,
    issuer: expectedIssuer,
    audience: expectedAudiences.length > 0 ? expectedAudiences : undefined,
    authorizedParties:
      expectedAuthorizedParties.length > 0 ? expectedAuthorizedParties : undefined,
  });

  if (expectedIssuer) {
    const tokenIssuer = typeof claims?.iss === 'string' ? claims.iss.trim() : '';
    if (tokenIssuer.replace(/\/+$/, '') !== expectedIssuer.replace(/\/+$/, '')) {
      throw new Error('Clerk token issuer mismatch');
    }
  }

  if (expectedAudiences.length > 0) {
    const rawAud = claims?.aud;
    const tokenAudiences = (
      typeof rawAud === 'string' ? [rawAud] : Array.isArray(rawAud) ? rawAud : []
    )
      .map((v) => String(v).trim())
      .filter(Boolean);
    if (
      tokenAudiences.length === 0 ||
      !tokenAudiences.some((a) => expectedAudiences.includes(a))
    ) {
      throw new Error('Clerk token missing or unauthorized audience claim');
    }
  }

  const sub = typeof claims?.sub === 'string' ? claims.sub.trim() : '';
  if (!sub) {
    throw new Error('Clerk token missing sub claim');
  }
  return { sub };
}

const defaultClerkAdapter: ClerkAdapter = {
  isConfigured: () => Boolean(env.clerkSecretKey || env.clerkJwtKey),

  verifyJwt: (token: string) =>
    verifyClerkJwtWithOptions(token, {
      secretKey: env.clerkSecretKey || undefined,
      jwtKey: env.clerkJwtKey || undefined,
      issuer: env.clerkIssuer || undefined,
      audience: env.clerkAudience,
      authorizedParties: env.clerkAuthorizedParties,
    }),

  fetchUserProfile: async (clerkUserId: string): Promise<ClerkUserProfile> => {
    const user = await getClerkClient().users.getUser(clerkUserId);

    const primaryEmailObj = user.emailAddresses.find(
      (e) => e.id === user.primaryEmailAddressId
    );
    const verifiedEmailObj =
      (primaryEmailObj?.verification?.status === 'verified' ? primaryEmailObj : undefined) ??
      user.emailAddresses.find((e) => e.verification?.status === 'verified');
    const verifiedEmail = verifiedEmailObj
      ? verifiedEmailObj.emailAddress.trim().toLowerCase()
      : null;

    const primaryPhoneObj = user.phoneNumbers.find(
      (p) => p.id === user.primaryPhoneNumberId
    );
    const verifiedPhoneObj =
      (primaryPhoneObj?.verification?.status === 'verified' ? primaryPhoneObj : undefined) ??
      user.phoneNumbers.find((p) => p.verification?.status === 'verified');
    const verifiedPhone = verifiedPhoneObj
      ? verifiedPhoneObj.phoneNumber.replace(/[\s()-]/g, '').trim()
      : null;

    const googleAccount = user.externalAccounts.find((acc) => {
      const provider = String(acc.provider || '').toLowerCase();
      return provider.includes('google') && acc.verification?.status === 'verified';
    });
    const hasGoogle = Boolean(googleAccount);

    const extFirst = (googleAccount as { firstName?: string | null } | undefined)?.firstName;
    const extLast = (googleAccount as { lastName?: string | null } | undefined)?.lastName;
    const extUsername = (googleAccount as { username?: string | null } | undefined)?.username;
    const combinedName = [user.firstName || extFirst, user.lastName || extLast]
      .filter(Boolean)
      .join(' ')
      .trim();
    const resolvedName =
      combinedName.length >= 2
        ? combinedName.slice(0, 120)
        : user.username && user.username.trim().length >= 2
        ? user.username.trim().slice(0, 120)
        : extUsername && extUsername.trim().length >= 2
        ? extUsername.trim().slice(0, 120)
        : null;

    return {
      clerkUserId: user.id,
      verifiedEmail,
      verifiedPhone,
      fullName: resolvedName,
      authProvider: hasGoogle ? 'google' : verifiedEmail ? 'email' : 'phone',
    };
  },
};

let activeAdapter: ClerkAdapter = defaultClerkAdapter;

/** Test-only override hook for deterministic unit & integration verification without network calls. */
export function setClerkAdapterForTests(adapter: ClerkAdapter | null): void {
  activeAdapter = adapter ?? defaultClerkAdapter;
}

export function getClerkAuthStatus(): {
  enabled: boolean;
  publishableKeyConfigured: boolean;
} {
  return {
    enabled: activeAdapter.isConfigured(),
    publishableKeyConfigured: Boolean(env.clerkPublishableKey),
  };
}

interface DbIdentityRow {
  id: string;
  role: 'PASSENGER' | 'OPERATIONS_ADMIN';
  is_guest: boolean;
  clerk_user_id?: string | null;
  email?: string | null;
  full_name?: string | null;
  email_verified?: boolean;
  phone_verified?: boolean;
}

const PLACEHOLDER_NAMES = new Set(['PRAVAHA Passenger', 'Guest Passenger', '']);

async function tryLinkExistingVerifiedEmailRow(
  email: string,
  clerkUserId: string,
  preferredName?: string | null
): Promise<ResolvedAuthIdentity | null> {
  const byEmail = await query<DbIdentityRow>(
    `SELECT id, role, is_guest, clerk_user_id, email_verified, full_name
     FROM users
     WHERE is_guest = FALSE AND LOWER(email) = LOWER($1)
     LIMIT 1`,
    [email]
  );
  const existing = byEmail.rows[0];
  if (!existing) return null;

  if (existing.clerk_user_id && existing.clerk_user_id !== clerkUserId) {
    throw new Error('Clerk identity conflict: email is already bound to another Clerk account');
  }
  if (!existing.email_verified) {
    throw new Error('Existing local account email is unverified and cannot be auto-linked');
  }

  const nextName =
    preferredName &&
    preferredName.trim().length >= 2 &&
    PLACEHOLDER_NAMES.has(String(existing.full_name || '').trim())
      ? preferredName.trim().slice(0, 120)
      : null;

  const linked = await query<DbIdentityRow>(
    `UPDATE users
     SET clerk_user_id = $2,
         full_name = COALESCE($3, full_name),
         updated_at = NOW()
     WHERE id = $1
       AND is_guest = FALSE
       AND email_verified = TRUE
       AND (clerk_user_id IS NULL OR clerk_user_id = $2)
     RETURNING id, role, is_guest`,
    [existing.id, clerkUserId, nextName]
  );
  if (!linked.rows[0]) {
    throw new Error('Clerk identity conflict while linking verified email account');
  }
  return {
    userId: String(linked.rows[0].id),
    role: linked.rows[0].role,
    isGuest: false,
  };
}

async function resolveOrProvisionClerkUser(
  clerkUserId: string
): Promise<ResolvedAuthIdentity> {
  // Fast path: indexed lookup when user is already mapped to this Clerk account
  const byClerk = await query<DbIdentityRow>(
    `SELECT id, role, is_guest, full_name, email
     FROM users
     WHERE clerk_user_id = $1 AND is_guest = FALSE
     LIMIT 1`,
    [clerkUserId]
  );
  if (byClerk.rows[0]) {
    const existingRow = byClerk.rows[0];
    const hasPlaceholderName = PLACEHOLDER_NAMES.has(String(existingRow.full_name || '').trim());
    if (hasPlaceholderName || !existingRow.email) {
      try {
        const refreshed = await activeAdapter.fetchUserProfile(clerkUserId);
        const upgradeName =
          hasPlaceholderName && refreshed.fullName && refreshed.fullName.trim().length >= 2
            ? refreshed.fullName.trim().slice(0, 120)
            : null;
        const upgradeEmail = !existingRow.email && refreshed.verifiedEmail ? refreshed.verifiedEmail : null;
        if (upgradeName || upgradeEmail) {
          await query(
            `UPDATE users
             SET full_name = COALESCE($2, full_name),
                 email = COALESCE(email, $3),
                 email_verified = CASE WHEN $3 IS NOT NULL THEN TRUE ELSE email_verified END,
                 updated_at = NOW()
             WHERE id = $1`,
            [existingRow.id, upgradeName, upgradeEmail]
          );
        }
      } catch {
        // Non-blocking profile enrichment; fast-path identity remains valid
      }
    }
    return {
      userId: String(existingRow.id),
      role: existingRow.role,
      isGuest: false,
    };
  }

  // First login from Clerk: fetch verified claims from Clerk server-side (never client headers/metadata)
  const profile = await activeAdapter.fetchUserProfile(clerkUserId);
  const normalizedPhone = profile.verifiedPhone
    ? profile.verifiedPhone.replace(/[\s()-]/g, '').trim()
    : null;

  // Safe linking strictly by VERIFIED local + Clerk email only (non-guest accounts)
  if (profile.verifiedEmail) {
    const emailLinked = await tryLinkExistingVerifiedEmailRow(
      profile.verifiedEmail,
      clerkUserId,
      profile.fullName
    );
    if (emailLinked) {
      return emailLinked;
    }
  }

  // Handle verified phone lookup / conflict even when verifiedEmail is also present
  let phoneToPersist: string | null = normalizedPhone;
  let phoneVerifiedToPersist = Boolean(normalizedPhone);

  if (normalizedPhone) {
    const byPhone = await query<DbIdentityRow>(
      `SELECT id, role, is_guest, clerk_user_id, email, phone_verified
       FROM users
       WHERE is_guest = FALSE
         AND REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', '') = $1
       ORDER BY phone_verified DESC
       LIMIT 1`,
      [normalizedPhone]
    );
    const existingPhoneRow = byPhone.rows[0];

    if (existingPhoneRow) {
      const ownedByDifferentClerk =
        Boolean(existingPhoneRow.clerk_user_id) &&
        existingPhoneRow.clerk_user_id !== clerkUserId;

      if (ownedByDifferentClerk) {
        if (!profile.verifiedEmail) {
          throw new Error(
            'Clerk identity conflict: phone number is already bound to another Clerk account'
          );
        }
        // Email is newly verified for this user; do not duplicate or claim another user's phone
        phoneToPersist = null;
        phoneVerifiedToPersist = false;
      } else if (!existingPhoneRow.phone_verified) {
        if (!profile.verifiedEmail) {
          throw new Error('Existing local account phone is unverified and cannot be auto-linked');
        }
        phoneToPersist = null;
        phoneVerifiedToPersist = false;
      } else if (!profile.verifiedEmail) {
        const linked = await query<DbIdentityRow>(
          `UPDATE users
           SET clerk_user_id = $2,
               updated_at = NOW()
           WHERE id = $1
             AND is_guest = FALSE
             AND phone_verified = TRUE
             AND (clerk_user_id IS NULL OR clerk_user_id = $2)
           RETURNING id, role, is_guest`,
          [existingPhoneRow.id, clerkUserId]
        );
        if (!linked.rows[0]) {
          throw new Error('Clerk identity conflict while linking verified phone account');
        }
        return {
          userId: String(linked.rows[0].id),
          role: linked.rows[0].role,
          isGuest: false,
        };
      } else if (!existingPhoneRow.email) {
        // Pre-existing phone-verified passenger without an email: safely attach verified Clerk ID + email
        const linkedPhoneAccount = await query<DbIdentityRow>(
          `UPDATE users
           SET clerk_user_id = $2,
               email = $3,
               email_verified = TRUE,
               updated_at = NOW()
           WHERE id = $1
             AND is_guest = FALSE
             AND phone_verified = TRUE
             AND email IS NULL
             AND (clerk_user_id IS NULL OR clerk_user_id = $2)
           RETURNING id, role, is_guest`,
          [existingPhoneRow.id, clerkUserId, profile.verifiedEmail]
        );
        if (linkedPhoneAccount.rows[0]) {
          return {
            userId: String(linkedPhoneAccount.rows[0].id),
            role: linkedPhoneAccount.rows[0].role,
            isGuest: false,
          };
        }
        phoneToPersist = null;
        phoneVerifiedToPersist = false;
      } else {
        // Existing verified phone belongs to another user with a different email: do not cross-link or duplicate phone
        phoneToPersist = null;
        phoneVerifiedToPersist = false;
      }
    }
  }

  const fallbackName =
    profile.fullName ||
    profile.verifiedEmail?.split('@')[0]?.replace(/[._-]+/g, ' ').trim().slice(0, 60) ||
    'PRAVAHA Passenger';
  const finalName = fallbackName.length >= 2 ? fallbackName : 'PRAVAHA Passenger';

  // Role is ALWAYS hardcoded to 'PASSENGER' on JIT provisioning; Clerk metadata is never trusted for role escalation
  try {
    const created = await query<DbIdentityRow>(
      `INSERT INTO users (
         clerk_user_id, email, email_verified, phone, phone_verified,
         full_name, is_guest, auth_provider, role, preferred_language
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, 'PASSENGER', 'en')
       RETURNING id, role, is_guest`,
      [
        clerkUserId,
        profile.verifiedEmail,
        Boolean(profile.verifiedEmail),
        phoneToPersist,
        phoneVerifiedToPersist,
        finalName,
        profile.authProvider,
      ]
    );
    return {
      userId: String(created.rows[0].id),
      role: created.rows[0].role,
      isGuest: false,
    };
  } catch (err) {
    // Handle concurrent first-request race (unique_violation 23505) gracefully
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      const retryByClerk = await query<DbIdentityRow>(
        `SELECT id, role, is_guest
         FROM users
         WHERE clerk_user_id = $1 AND is_guest = FALSE
         LIMIT 1`,
        [clerkUserId]
      );
      if (retryByClerk.rows[0]) {
        return {
          userId: String(retryByClerk.rows[0].id),
          role: retryByClerk.rows[0].role,
          isGuest: false,
        };
      }
      if (profile.verifiedEmail) {
        const retryEmailLinked = await tryLinkExistingVerifiedEmailRow(
          profile.verifiedEmail,
          clerkUserId
        );
        if (retryEmailLinked) {
          return retryEmailLinked;
        }
      }
    }
    throw err;
  }
}

/**
 * Cryptographically verifies a Clerk session JWT and resolves it to PRAVAHA's
 * permanent PostgreSQL UUID identity & authoritative DB role.
 */
export async function verifyAndResolveClerkToken(
  token: string
): Promise<ResolvedAuthIdentity> {
  if (!activeAdapter.isConfigured()) {
    console.warn('[AuthDiag]', JSON.stringify({ stage: 'backend_verification_failed', reason: 'CLERK_NOT_CONFIGURED' }));
    throw new Error('Clerk authentication is not configured on this server.');
  }
  let sub = '';
  try {
    const verified = await activeAdapter.verifyJwt(token);
    sub = verified.sub;
  } catch (err) {
    console.warn(
      '[AuthDiag]',
      JSON.stringify({
        stage: 'backend_verification_failed',
        reason: err instanceof Error ? err.message.slice(0, 120) : 'JWT verification error',
      })
    );
    throw err;
  }
  try {
    const identity = await resolveOrProvisionClerkUser(sub);
    console.info(
      '[AuthDiag]',
      JSON.stringify({
        stage: 'passenger_identity_resolved',
        provider: 'clerk',
        role: identity.role,
        isGuest: identity.isGuest,
      })
    );
    return identity;
  } catch (err) {
    console.warn(
      '[AuthDiag]',
      JSON.stringify({
        stage: 'passenger_identity_failed',
        reason: err instanceof Error ? err.message.slice(0, 120) : 'Identity mapping error',
      })
    );
    throw err;
  }
}
