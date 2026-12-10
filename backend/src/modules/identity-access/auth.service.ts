import {
  AccessibilityPrefs,
  LanguageCode,
  NotificationPrefs,
  UserRole,
  UserSummaryDto,
} from '@pravaha/contracts';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { env } from '../../config/env';
import { signAuthToken } from '../../middleware/auth';
import { AuthRepository, authRepository } from './auth.repository';

export const OTP_EXPIRY_SECONDS = 300;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_RATE_LIMIT_WINDOW_MINUTES = 15;
export const OTP_RATE_LIMIT_MAX_REQUESTS = 5;
export const OTP_MAX_ATTEMPTS = 5;

export class AuthServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: Record<string, unknown>
  ) {
    super(String(payload.error ?? 'Authentication error'));
    this.name = 'AuthServiceError';
  }
}

export function serializeUser(row: Record<string, unknown>): UserSummaryDto {
  const isGuest = Boolean(row.is_guest);
  return {
    id: String(row.id),
    email: (row.email as string | null | undefined) ?? null,
    emailVerified: Boolean(row.email_verified),
    phone: (row.phone as string | null | undefined) ?? null,
    phoneVerified: Boolean(row.phone_verified),
    fullName: String(row.full_name),
    isGuest,
    authProvider:
      (row.auth_provider as 'email' | 'google' | 'phone' | 'guest' | undefined) ??
      (isGuest ? 'guest' : 'email'),
    role: row.role as UserRole,
    preferredLanguage: row.preferred_language as LanguageCode,
    notificationPrefs: row.notification_prefs as NotificationPrefs,
    accessibilityPrefs: row.accessibility_prefs as AccessibilityPrefs,
    createdAt: row.created_at as string | Date | undefined,
  };
}

export function normalizePhoneE164(raw: string): string | null {
  const cleaned = raw.replace(/[\s()-]/g, '').trim();
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function hashOtpCode(phoneE164: string, otp: string): string {
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`${phoneE164}:${otp}`)
    .digest('hex');
}

function hashEmailOtpCode(email: string, otp: string): string {
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`email-otp:${email}:${otp}`)
    .digest('hex');
}

/** Handles passenger registration, login, guest creation, preferences, and phone OTP auth. */
export class AuthService {
  constructor(private readonly repo: AuthRepository = authRepository) {}

  async findOrCreatePhoneUserSession(params: {
    phone: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const existing = await this.repo.findNonGuestByPhone(params.phone);
    const userRow = existing
      ? await this.repo.markPhoneVerified(String(existing.id), params.phone)
      : await this.repo.createPhonePassenger(
          params.phone,
          params.fullName?.trim() || 'PRAVAHA Passenger',
          params.preferredLanguage ?? 'en'
        );

    const user = serializeUser(userRow);
    const token = signAuthToken({
      userId: user.id,
      role: user.role || 'PASSENGER',
      isGuest: false,
    });
    return { token, user };
  }

  async registerPassenger(params: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const email = params.email.toLowerCase().trim();
    const existingId = await this.repo.findUserIdByEmail(email);
    if (existingId) {
      throw new AuthServiceError(409, { error: 'An account with this email already exists' });
    }

    const hash = await bcrypt.hash(params.password, 10);
    const created = await this.repo.createEmailPassenger({
      email,
      phone: params.phone ?? null,
      passwordHash: hash,
      fullName: params.fullName.trim(),
      preferredLanguage: params.preferredLanguage ?? 'en',
    });

    const user = serializeUser(created);
    const token = signAuthToken({
      userId: user.id,
      role: 'PASSENGER',
      isGuest: false,
    });
    return { token, user };
  }

  async login(emailInput: string, password: string) {
    const email = emailInput.toLowerCase().trim();
    const row = await this.repo.findUserWithPasswordByEmail(email);
    if (!row) {
      throw new AuthServiceError(401, { error: 'Invalid email or password' });
    }

    const ok = await bcrypt.compare(password, String(row.password_hash || ''));
    if (!ok) {
      throw new AuthServiceError(401, { error: 'Invalid email or password' });
    }

    const user = serializeUser(row);
    const token = signAuthToken({
      userId: user.id,
      role: row.role as UserRole,
      isGuest: Boolean(row.is_guest),
    });
    return { token, user };
  }

  async createGuestSession(params: {
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const created = await this.repo.createGuestPassenger(
      params.fullName?.trim() || 'Guest Passenger',
      params.preferredLanguage ?? 'en'
    );
    const user = serializeUser(created);
    const token = signAuthToken({
      userId: user.id,
      role: 'PASSENGER',
      isGuest: true,
    });
    return { token, user };
  }

  async getCurrentUser(userId: string) {
    const row = await this.repo.findPublicUserById(userId);
    if (!row) {
      throw new AuthServiceError(404, { error: 'User not found' });
    }
    return serializeUser(row);
  }

  async updatePreferences(
    userId: string,
    body: {
      fullName?: string;
      phone?: string;
      preferredLanguage?: LanguageCode;
      notificationPrefs?: Partial<NotificationPrefs>;
      accessibilityPrefs?: Partial<AccessibilityPrefs>;
      clientUpdatedAt?: string;
    }
  ) {
    const row = await this.repo.findUserPrefsById(userId);
    if (!row) {
      throw new AuthServiceError(404, { error: 'User not found' });
    }

    // Protect newer authoritative preferences against stale offline queue replays
    if (body.clientUpdatedAt) {
      const clientTs = new Date(body.clientUpdatedAt).getTime();
      const serverTs = new Date(row.updated_at).getTime();
      if (Number.isFinite(clientTs) && Number.isFinite(serverTs) && serverTs > clientTs) {
        return this.getCurrentUser(userId);
      }
    }

    const nextNotif = { ...(row.notification_prefs as object), ...(body.notificationPrefs ?? {}) };
    const nextAccess = { ...(row.accessibility_prefs as object), ...(body.accessibilityPrefs ?? {}) };

    const nextPhone =
      body.phone !== undefined ? (body.phone.trim().length > 0 ? body.phone.trim() : null) : row.phone;
    const prevComparable = row.phone ? normalizePhoneE164(row.phone) ?? row.phone.trim() : null;
    const nextComparable = nextPhone ? normalizePhoneE164(nextPhone) ?? nextPhone : null;
    const phoneChanged = body.phone !== undefined && nextComparable !== prevComparable;
    const nextPhoneVerified = phoneChanged ? false : Boolean(row.phone_verified);

    const updated = await this.repo.updatePreferences({
      userId,
      fullName: body.fullName?.trim() ?? row.full_name,
      phone: nextPhone,
      phoneVerified: nextPhoneVerified,
      preferredLanguage: body.preferredLanguage ?? row.preferred_language,
      notificationPrefs: nextNotif as Record<string, unknown>,
      accessibilityPrefs: nextAccess as Record<string, unknown>,
    });

    return serializeUser(updated);
  }

  async requestOtp(
    rawPhone: string,
    isSmsConfigured: () => boolean,
    sendSms: (phoneE164: string, otpCode: string) => Promise<void>
  ) {
    const phone = normalizePhoneE164(rawPhone);
    if (!phone) {
      throw new AuthServiceError(400, {
        error: 'Enter a valid mobile number with country code (e.g. +919876543210).',
        code: 'INVALID_PHONE_NUMBER',
      });
    }

    if (!isSmsConfigured()) {
      throw new AuthServiceError(503, {
        error:
          'SMS OTP service is not configured on the server. Configure TWILIO_* or MSG91_* credentials to enable mobile verification.',
        code: 'SMS_PROVIDER_NOT_CONFIGURED',
      });
    }

    const latestCreatedAt = await this.repo.findLatestActiveOtpCreatedAt(phone);
    if (latestCreatedAt) {
      const elapsedSec = Math.floor((Date.now() - new Date(latestCreatedAt).getTime()) / 1000);
      if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
        const retryAfterSeconds = OTP_RESEND_COOLDOWN_SECONDS - elapsedSec;
        throw new AuthServiceError(429, {
          error: `Please wait ${retryAfterSeconds}s before requesting a new OTP.`,
          code: 'OTP_RESEND_COOLDOWN',
          retryAfterSeconds,
        });
      }
    }

    const recentCount = await this.repo.countRecentOtpRequests(phone, OTP_RATE_LIMIT_WINDOW_MINUTES);
    if (recentCount >= OTP_RATE_LIMIT_MAX_REQUESTS) {
      throw new AuthServiceError(429, {
        error: 'Too many OTP requests for this number. Please try again in 15 minutes.',
        code: 'OTP_RATE_LIMITED',
      });
    }

    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashOtpCode(phone, otpCode);
    const challengeId = await this.repo.consumePendingOtpsAndInsert(
      phone,
      otpHash,
      OTP_EXPIRY_SECONDS,
      OTP_MAX_ATTEMPTS
    );

    try {
      await sendSms(phone, otpCode);
    } catch (smsErr) {
      await this.repo.deleteOtpChallenge(challengeId);
      throw new AuthServiceError(502, {
        error: (smsErr as Error).message || 'Failed to dispatch verification SMS.',
        code: 'SMS_DELIVERY_FAILED',
      });
    }

    return {
      sent: true,
      expiresInSeconds: OTP_EXPIRY_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    };
  }

  async verifyOtp(params: {
    phone: string;
    otp: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const phone = normalizePhoneE164(params.phone);
    if (!phone) {
      throw new AuthServiceError(400, {
        error: 'Enter a valid mobile number with country code.',
        code: 'INVALID_PHONE_NUMBER',
      });
    }

    const challenge = await this.repo.findLatestActiveOtpChallenge(phone);
    if (!challenge) {
      throw new AuthServiceError(400, {
        error: 'No active OTP challenge found. Request a new code.',
        code: 'OTP_NOT_FOUND',
      });
    }

    if (new Date(challenge.expires_at).getTime() <= Date.now()) {
      throw new AuthServiceError(400, {
        error: 'Verification code has expired. Please request a new code.',
        code: 'OTP_EXPIRED',
      });
    }

    if (challenge.attempts >= challenge.max_attempts) {
      throw new AuthServiceError(429, {
        error: 'Too many incorrect attempts. Please request a new code.',
        code: 'OTP_MAX_ATTEMPTS',
      });
    }

    const expectedBuf = Buffer.from(challenge.otp_hash, 'hex');
    const providedBuf = Buffer.from(hashOtpCode(phone, params.otp), 'hex');
    const matched =
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!matched) {
      const nextAttempts = challenge.attempts + 1;
      await this.repo.updateOtpAttempts(challenge.id, nextAttempts);
      const remainingAttempts = Math.max(0, challenge.max_attempts - nextAttempts);
      if (remainingAttempts === 0) {
        throw new AuthServiceError(429, {
          error: 'Too many incorrect attempts. Please request a new code.',
          code: 'OTP_MAX_ATTEMPTS',
        });
      }
      throw new AuthServiceError(401, {
        error: 'Invalid verification code.',
        code: 'OTP_INVALID',
        remainingAttempts,
      });
    }

    await this.repo.consumeOtpChallenge(challenge.id);
    return this.findOrCreatePhoneUserSession({
      phone,
      fullName: params.fullName,
      preferredLanguage: params.preferredLanguage,
    });
  }

  async findOrCreateEmailUserSession(params: {
    email: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const email = params.email.toLowerCase().trim();
    const existing = await this.repo.findNonGuestByEmail(email);
    const derivedName =
      params.fullName?.trim() ||
      email.split('@')[0]?.replace(/[._-]+/g, ' ').trim().slice(0, 60) ||
      'PRAVAHA Passenger';

    const userRow = existing
      ? await this.repo.markEmailVerified(String(existing.id), email)
      : await this.repo.createEmailOtpPassenger(
          email,
          derivedName.length >= 2 ? derivedName : 'PRAVAHA Passenger',
          params.preferredLanguage ?? 'en'
        );

    const user = serializeUser(userRow);
    const token = signAuthToken({
      userId: user.id,
      role: user.role || 'PASSENGER',
      isGuest: false,
    });
    return { token, user };
  }

  async findOrCreateGoogleUserSession(params: {
    googleSub: string;
    email: string;
    fullName?: string | null;
    preferredLanguage?: LanguageCode;
  }) {
    const email = params.email.toLowerCase().trim();
    let userRow = await this.repo.findNonGuestByGoogleSub(params.googleSub);

    if (userRow) {
      userRow = await this.repo.markEmailVerified(String(userRow.id), email);
    } else {
      const existingByEmail = await this.repo.findNonGuestByEmail(email);
      if (existingByEmail) {
        userRow = await this.repo.linkGoogleSubAndVerifyEmail(
          String(existingByEmail.id),
          params.googleSub,
          email
        );
      } else {
        const resolvedName =
          params.fullName?.trim() && params.fullName.trim().length >= 2
            ? params.fullName.trim()
            : email.split('@')[0]?.replace(/[._-]+/g, ' ').trim().slice(0, 60) ||
              'PRAVAHA Passenger';
        userRow = await this.repo.createGooglePassenger({
          email,
          googleSub: params.googleSub,
          fullName: resolvedName.length >= 2 ? resolvedName : 'PRAVAHA Passenger',
          preferredLanguage: params.preferredLanguage ?? 'en',
        });
      }
    }

    const user = serializeUser(userRow);
    const token = signAuthToken({
      userId: user.id,
      role: user.role || 'PASSENGER',
      isGuest: false,
    });
    return { token, user };
  }

  async requestEmailOtp(
    rawEmail: string,
    isEmailConfigured: () => boolean,
    sendEmail: (email: string, otpCode: string, expiryMinutes: number) => Promise<void>
  ) {
    const email = rawEmail.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthServiceError(400, {
        error: 'Enter a valid email address.',
        code: 'INVALID_EMAIL_ADDRESS',
      });
    }

    if (!isEmailConfigured()) {
      throw new AuthServiceError(503, {
        error:
          'Email verification service is not configured on the server. Configure RESEND_API_KEY, BREVO_API_KEY, or SMTP_* credentials.',
        code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
      });
    }

    const latestCreatedAt = await this.repo.findLatestActiveEmailOtpCreatedAt(email);
    if (latestCreatedAt) {
      const elapsedSec = Math.floor((Date.now() - new Date(latestCreatedAt).getTime()) / 1000);
      if (elapsedSec < OTP_RESEND_COOLDOWN_SECONDS) {
        const retryAfterSeconds = OTP_RESEND_COOLDOWN_SECONDS - elapsedSec;
        throw new AuthServiceError(429, {
          error: `Please wait ${retryAfterSeconds}s before requesting a new verification code.`,
          code: 'OTP_RESEND_COOLDOWN',
          retryAfterSeconds,
        });
      }
    }

    const recentCount = await this.repo.countRecentEmailOtpRequests(
      email,
      OTP_RATE_LIMIT_WINDOW_MINUTES
    );
    if (recentCount >= OTP_RATE_LIMIT_MAX_REQUESTS) {
      throw new AuthServiceError(429, {
        error: 'Too many OTP requests for this email. Please try again in 15 minutes.',
        code: 'OTP_RATE_LIMITED',
      });
    }

    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const otpHash = hashEmailOtpCode(email, otpCode);
    const challengeId = await this.repo.consumePendingEmailOtpsAndInsert(
      email,
      otpHash,
      OTP_EXPIRY_SECONDS,
      OTP_MAX_ATTEMPTS
    );

    try {
      await sendEmail(email, otpCode, Math.round(OTP_EXPIRY_SECONDS / 60));
    } catch (mailErr) {
      await this.repo.deleteEmailOtpChallenge(challengeId);
      throw new AuthServiceError(502, {
        error: (mailErr as Error).message || 'Failed to deliver verification email.',
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }

    return {
      sent: true,
      expiresInSeconds: OTP_EXPIRY_SECONDS,
      resendCooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    };
  }

  async verifyEmailOtp(params: {
    email: string;
    otp: string;
    fullName?: string;
    preferredLanguage?: LanguageCode;
  }) {
    const email = params.email.toLowerCase().trim();
    const challenge = await this.repo.findLatestActiveEmailOtpChallenge(email);
    if (!challenge) {
      throw new AuthServiceError(400, {
        error: 'No active verification code found. Request a new code.',
        code: 'OTP_NOT_FOUND',
      });
    }

    if (new Date(challenge.expires_at).getTime() <= Date.now()) {
      throw new AuthServiceError(400, {
        error: 'Verification code has expired. Please request a new code.',
        code: 'OTP_EXPIRED',
      });
    }

    if (challenge.attempts >= challenge.max_attempts) {
      throw new AuthServiceError(429, {
        error: 'Too many incorrect attempts. Please request a new code.',
        code: 'OTP_MAX_ATTEMPTS',
      });
    }

    const expectedBuf = Buffer.from(challenge.otp_hash, 'hex');
    const providedBuf = Buffer.from(hashEmailOtpCode(email, params.otp), 'hex');
    const matched =
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!matched) {
      const nextAttempts = challenge.attempts + 1;
      await this.repo.updateEmailOtpAttempts(challenge.id, nextAttempts);
      const remainingAttempts = Math.max(0, challenge.max_attempts - nextAttempts);
      if (remainingAttempts === 0) {
        throw new AuthServiceError(429, {
          error: 'Too many incorrect attempts. Please request a new code.',
          code: 'OTP_MAX_ATTEMPTS',
        });
      }
      throw new AuthServiceError(401, {
        error: 'Invalid verification code.',
        code: 'OTP_INVALID',
        remainingAttempts,
      });
    }

    const consumed = await this.repo.consumeEmailOtpChallenge(challenge.id);
    if (!consumed) {
      throw new AuthServiceError(400, {
        error: 'This verification code has already been used. Request a new code.',
        code: 'OTP_ALREADY_USED',
      });
    }

    return this.findOrCreateEmailUserSession({
      email,
      fullName: params.fullName,
      preferredLanguage: params.preferredLanguage,
    });
  }
}

export const authService = new AuthService();
