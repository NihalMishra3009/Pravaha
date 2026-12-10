import { query } from '../../db/pool';

export interface UserPrefsRecord {
  full_name: string;
  phone: string | null;
  phone_verified: boolean;
  preferred_language: string;
  notification_prefs: Record<string, unknown>;
  accessibility_prefs: Record<string, unknown>;
  updated_at: Date | string;
}

export interface OtpChallengeRecord {
  id: string;
  otp_hash: string;
  expires_at: Date;
  attempts: number;
  max_attempts: number;
}

const USER_PUBLIC_COLUMNS =
  'id, email, email_verified, phone, phone_verified, full_name, is_guest, auth_provider, role, preferred_language, notification_prefs, accessibility_prefs, created_at';

/** Persistence adapter for user accounts and SMS OTP challenge rows. */
export class AuthRepository {
  async findNonGuestByPhone(phone: string) {
    const res = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}
       FROM users
       WHERE is_guest = FALSE AND REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', '') = $1
       LIMIT 1`,
      [phone]
    );
    return res.rows[0] ?? null;
  }

  async markPhoneVerified(userId: string, phone: string) {
    const res = await query(
      `UPDATE users
       SET phone = $2, phone_verified = TRUE, updated_at = NOW()
       WHERE id = $1
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [userId, phone]
    );
    return res.rows[0];
  }

  async createPhonePassenger(phone: string, fullName: string, preferredLanguage: string) {
    const res = await query(
      `INSERT INTO users (phone, phone_verified, full_name, is_guest, role, preferred_language)
       VALUES ($1, TRUE, $2, FALSE, 'PASSENGER', $3)
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [phone, fullName, preferredLanguage]
    );
    return res.rows[0];
  }

  async findUserIdByEmail(email: string): Promise<string | null> {
    const res = await query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email]);
    return res.rows[0]?.id ?? null;
  }

  async createEmailPassenger(params: {
    email: string;
    phone: string | null;
    passwordHash: string;
    fullName: string;
    preferredLanguage: string;
  }) {
    const res = await query(
      `INSERT INTO users (email, phone, password_hash, full_name, is_guest, role, preferred_language)
       VALUES ($1, $2, $3, $4, FALSE, 'PASSENGER', $5)
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [
        params.email,
        params.phone,
        params.passwordHash,
        params.fullName,
        params.preferredLanguage,
      ]
    );
    return res.rows[0];
  }

  async findUserWithPasswordByEmail(email: string) {
    const res = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}, password_hash FROM users WHERE email = $1`,
      [email]
    );
    return res.rows[0] ?? null;
  }

  async createGuestPassenger(fullName: string, preferredLanguage: string) {
    const res = await query(
      `INSERT INTO users (full_name, is_guest, auth_provider, role, preferred_language)
       VALUES ($1, TRUE, 'guest', 'PASSENGER', $2)
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [fullName, preferredLanguage]
    );
    return res.rows[0];
  }

  async findNonGuestByEmail(email: string) {
    const res = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}
       FROM users
       WHERE is_guest = FALSE AND LOWER(email) = LOWER($1)
       LIMIT 1`,
      [email]
    );
    return res.rows[0] ?? null;
  }

  async markEmailVerified(userId: string, email: string) {
    const res = await query(
      `UPDATE users
       SET email = COALESCE(email, $2), email_verified = TRUE, updated_at = NOW()
       WHERE id = $1
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [userId, email]
    );
    return res.rows[0];
  }

  async createEmailOtpPassenger(email: string, fullName: string, preferredLanguage: string) {
    const res = await query(
      `INSERT INTO users (email, email_verified, full_name, is_guest, auth_provider, role, preferred_language)
       VALUES ($1, TRUE, $2, FALSE, 'email', 'PASSENGER', $3)
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [email, fullName, preferredLanguage]
    );
    return res.rows[0];
  }

  async findNonGuestByGoogleSub(googleSub: string) {
    const res = await query(
      `SELECT ${USER_PUBLIC_COLUMNS}
       FROM users
       WHERE is_guest = FALSE AND google_sub = $1
       LIMIT 1`,
      [googleSub]
    );
    return res.rows[0] ?? null;
  }

  async linkGoogleSubAndVerifyEmail(userId: string, googleSub: string, email: string) {
    const res = await query(
      `UPDATE users
       SET google_sub = $2,
           email = COALESCE(email, $3),
           email_verified = TRUE,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [userId, googleSub, email]
    );
    return res.rows[0];
  }

  async createGooglePassenger(params: {
    email: string;
    googleSub: string;
    fullName: string;
    preferredLanguage: string;
  }) {
    const res = await query(
      `INSERT INTO users (email, email_verified, google_sub, full_name, is_guest, auth_provider, role, preferred_language)
       VALUES ($1, TRUE, $2, $3, FALSE, 'google', 'PASSENGER', $4)
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [params.email, params.googleSub, params.fullName, params.preferredLanguage]
    );
    return res.rows[0];
  }

  async findPublicUserById(userId: string) {
    const res = await query(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = $1`, [userId]);
    return res.rows[0] ?? null;
  }

  async findUserPrefsById(userId: string): Promise<UserPrefsRecord | null> {
    const res = await query<UserPrefsRecord>(
      `SELECT full_name, phone, phone_verified, preferred_language, notification_prefs, accessibility_prefs, updated_at
       FROM users WHERE id = $1`,
      [userId]
    );
    return res.rows[0] ?? null;
  }

  async updatePreferences(params: {
    userId: string;
    fullName: string;
    phone: string | null;
    phoneVerified: boolean;
    preferredLanguage: string;
    notificationPrefs: Record<string, unknown>;
    accessibilityPrefs: Record<string, unknown>;
  }) {
    const res = await query(
      `UPDATE users
       SET full_name = $2,
           phone = $3,
           phone_verified = $4,
           preferred_language = $5,
           notification_prefs = $6,
           accessibility_prefs = $7,
           updated_at = NOW()
       WHERE id = $1
       RETURNING ${USER_PUBLIC_COLUMNS}`,
      [
        params.userId,
        params.fullName,
        params.phone,
        params.phoneVerified,
        params.preferredLanguage,
        JSON.stringify(params.notificationPrefs),
        JSON.stringify(params.accessibilityPrefs),
      ]
    );
    return res.rows[0];
  }

  async findLatestActiveOtpCreatedAt(phone: string): Promise<Date | null> {
    const res = await query<{ created_at: Date }>(
      `SELECT created_at
       FROM otp_challenges
       WHERE phone = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [phone]
    );
    return res.rows[0]?.created_at ?? null;
  }

  async countRecentOtpRequests(phone: string, windowMinutes: number): Promise<number> {
    const res = await query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM otp_challenges
       WHERE phone = $1 AND created_at > NOW() - ($2 || ' minutes')::interval`,
      [phone, String(windowMinutes)]
    );
    return parseInt(res.rows[0].count, 10);
  }

  async consumePendingOtpsAndInsert(
    phone: string,
    otpHash: string,
    expirySeconds: number,
    maxAttempts: number
  ): Promise<string> {
    await query(
      `UPDATE otp_challenges
       SET consumed_at = NOW()
       WHERE phone = $1 AND consumed_at IS NULL`,
      [phone]
    );
    const inserted = await query<{ id: string }>(
      `INSERT INTO otp_challenges (phone, otp_hash, expires_at, max_attempts)
       VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, $4)
       RETURNING id`,
      [phone, otpHash, String(expirySeconds), maxAttempts]
    );
    return inserted.rows[0].id;
  }

  async deleteOtpChallenge(id: string): Promise<void> {
    await query('DELETE FROM otp_challenges WHERE id = $1', [id]);
  }

  async findLatestActiveOtpChallenge(phone: string): Promise<OtpChallengeRecord | null> {
    const res = await query<OtpChallengeRecord>(
      `SELECT id, otp_hash, expires_at, attempts, max_attempts
       FROM otp_challenges
       WHERE phone = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [phone]
    );
    return res.rows[0] ?? null;
  }

  async updateOtpAttempts(id: string, nextAttempts: number): Promise<void> {
    await query('UPDATE otp_challenges SET attempts = $2 WHERE id = $1', [id, nextAttempts]);
  }

  async consumeOtpChallenge(id: string): Promise<void> {
    await query('UPDATE otp_challenges SET consumed_at = NOW() WHERE id = $1', [id]);
  }

  async findLatestActiveEmailOtpCreatedAt(email: string): Promise<Date | null> {
    const res = await query<{ created_at: Date }>(
      `SELECT created_at
       FROM email_otp_challenges
       WHERE email = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [email]
    );
    return res.rows[0]?.created_at ?? null;
  }

  async countRecentEmailOtpRequests(email: string, windowMinutes: number): Promise<number> {
    const res = await query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM email_otp_challenges
       WHERE email = $1 AND created_at > NOW() - ($2 || ' minutes')::interval`,
      [email, String(windowMinutes)]
    );
    return parseInt(res.rows[0].count, 10);
  }

  async consumePendingEmailOtpsAndInsert(
    email: string,
    otpHash: string,
    expirySeconds: number,
    maxAttempts: number
  ): Promise<string> {
    await query(
      `UPDATE email_otp_challenges
       SET consumed_at = NOW()
       WHERE email = $1 AND consumed_at IS NULL`,
      [email]
    );
    const inserted = await query<{ id: string }>(
      `INSERT INTO email_otp_challenges (email, otp_hash, expires_at, max_attempts)
       VALUES ($1, $2, NOW() + ($3 || ' seconds')::interval, $4)
       RETURNING id`,
      [email, otpHash, String(expirySeconds), maxAttempts]
    );
    return inserted.rows[0].id;
  }

  async deleteEmailOtpChallenge(id: string): Promise<void> {
    await query('DELETE FROM email_otp_challenges WHERE id = $1', [id]);
  }

  async findLatestActiveEmailOtpChallenge(email: string): Promise<OtpChallengeRecord | null> {
    const res = await query<OtpChallengeRecord>(
      `SELECT id, otp_hash, expires_at, attempts, max_attempts
       FROM email_otp_challenges
       WHERE email = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1`,
      [email]
    );
    return res.rows[0] ?? null;
  }

  async updateEmailOtpAttempts(id: string, nextAttempts: number): Promise<void> {
    await query('UPDATE email_otp_challenges SET attempts = $2 WHERE id = $1', [id, nextAttempts]);
  }

  async consumeEmailOtpChallenge(id: string): Promise<boolean> {
    const res = await query(
      'UPDATE email_otp_challenges SET consumed_at = NOW() WHERE id = $1 AND consumed_at IS NULL RETURNING id',
      [id]
    );
    return Boolean(res.rowCount && res.rowCount > 0);
  }
}

export const authRepository = new AuthRepository();
