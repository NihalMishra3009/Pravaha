import assert from 'node:assert/strict';
import express from 'express';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import { runMigrations } from '../db/migrate';
import { pool, query } from '../db/pool';
import { errorHandler } from '../middleware/errorHandler';
import { createAuthRouter, GoogleVerificationError } from '../modules/identity-access';

const realApp = createApp();

describe('Email OTP & Google Sign-In Authentication API', () => {
  const newUserEmail = 'pravaha.new.passenger@example.com';
  const existingUserEmail = 'pravaha.existing.passenger@example.com';
  const googleOnlyEmail = 'pravaha.google.passenger@example.com';
  let capturedEmailOtp = '';
  let capturedTargetEmail = '';

  const configuredApp = express();
  configuredApp.use(express.json());
  configuredApp.use(
    '/api/auth',
    createAuthRouter({
      isEmailConfigured: () => true,
      getEmailProviderName: () => 'resend',
      sendEmailOtp: async (email, otp) => {
        capturedTargetEmail = email;
        capturedEmailOtp = otp;
      },
      getGoogleStatus: () => ({ enabled: true }),
      verifyGoogleIdToken: async (idToken) => {
        if (idToken === 'valid-existing-email-google-token') {
          return {
            googleSub: 'google-sub-existing-1001',
            email: existingUserEmail,
            emailVerified: true,
            fullName: 'Existing Passenger Google',
          };
        }
        if (idToken === 'valid-new-google-token') {
          return {
            googleSub: 'google-sub-new-2002',
            email: googleOnlyEmail,
            emailVerified: true,
            fullName: 'Aarav Patel',
          };
        }
        if (idToken === 'expired-google-token') {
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
      },
    })
  );
  configuredApp.use(errorHandler);

  const cleanup = async () => {
    await query('DELETE FROM email_otp_challenges WHERE email IN ($1, $2, $3)', [
      newUserEmail,
      existingUserEmail,
      googleOnlyEmail,
    ]);
    await query('DELETE FROM users WHERE email IN ($1, $2, $3)', [
      newUserEmail,
      existingUserEmail,
      googleOnlyEmail,
    ]);
  };

  before(async () => {
    await runMigrations();
    await cleanup();
  });

  after(async () => {
    await cleanup();
    await pool.end();
  });

  it('reports unconfigured email/google providers honestly without simulating delivery', async () => {
    const emailStatus = await request(realApp).get('/api/auth/email-otp/status');
    assert.equal(emailStatus.status, 200);
    assert.equal(emailStatus.body.emailConfigured, false);

    const emailReq = await request(realApp)
      .post('/api/auth/email-otp/request')
      .send({ email: newUserEmail });
    assert.equal(emailReq.status, 503);
    assert.equal(emailReq.body.code, 'EMAIL_PROVIDER_NOT_CONFIGURED');

    const googleStatus = await request(realApp).get('/api/auth/google/status');
    assert.equal(googleStatus.status, 200);
    assert.equal(googleStatus.body.enabled, false);

    const googleReq = await request(realApp)
      .post('/api/auth/google')
      .send({ idToken: 'a'.repeat(30) });
    assert.equal(googleReq.status, 503);
    assert.equal(googleReq.body.code, 'GOOGLE_AUTH_NOT_CONFIGURED');
  });

  it('registers new email via OTP, protects OTP in DB as hash, blocks reuse, and preserves account on re-login', async () => {
    const reqRes = await request(configuredApp)
      .post('/api/auth/email-otp/request')
      .send({ email: `  ${newUserEmail.toUpperCase()}  ` });
    assert.equal(reqRes.status, 200);
    assert.equal(reqRes.body.sent, true);
    assert.equal(reqRes.body.expiresInSeconds, 300);
    assert.equal(reqRes.body.otp, undefined);
    assert.equal(capturedTargetEmail, newUserEmail);
    assert.match(capturedEmailOtp, /^\d{6}$/);

    // Verify stored OTP in PostgreSQL is hashed, never plaintext
    const dbRow = await query<{ otp_hash: string }>(
      'SELECT otp_hash FROM email_otp_challenges WHERE email = $1 ORDER BY created_at DESC LIMIT 1',
      [newUserEmail]
    );
    assert.equal(dbRow.rowCount, 1);
    assert.notEqual(dbRow.rows[0].otp_hash, capturedEmailOtp);
    assert.equal(dbRow.rows[0].otp_hash.length, 64);

    // Resend cooldown enforced
    const cooldownRes = await request(configuredApp)
      .post('/api/auth/email-otp/request')
      .send({ email: newUserEmail });
    assert.equal(cooldownRes.status, 429);
    assert.equal(cooldownRes.body.code, 'OTP_RESEND_COOLDOWN');

    // Verify with correct OTP creates account and returns PRAVAHA JWT
    const verifyRes = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: newUserEmail, otp: capturedEmailOtp, fullName: 'Nihal Sharma', preferredLanguage: 'hi' });
    assert.equal(verifyRes.status, 200);
    assert.ok(verifyRes.body.token);
    assert.equal(verifyRes.body.user.email, newUserEmail);
    assert.equal(verifyRes.body.user.emailVerified, true);
    assert.equal(verifyRes.body.user.fullName, 'Nihal Sharma');
    assert.equal(verifyRes.body.user.preferredLanguage, 'hi');

    // Replay / reuse of the same OTP rejected
    const reuseRes = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: newUserEmail, otp: capturedEmailOtp });
    assert.equal(reuseRes.status, 400);
    assert.equal(reuseRes.body.code, 'OTP_NOT_FOUND');

    // Existing passenger logs in again via Email OTP retaining original user ID
    await query('DELETE FROM email_otp_challenges WHERE email = $1', [newUserEmail]);
    const req2 = await request(configuredApp)
      .post('/api/auth/email-otp/request')
      .send({ email: newUserEmail });
    assert.equal(req2.status, 200);

    const verify2 = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: newUserEmail, otp: capturedEmailOtp });
    assert.equal(verify2.status, 200);
    assert.equal(verify2.body.user.id, verifyRes.body.user.id);
    assert.equal(verify2.body.user.fullName, 'Nihal Sharma');
  });

  it('rejects wrong OTP, locks after 5 attempts, enforces rate limits, and rejects expired OTPs', async () => {
    await query('DELETE FROM email_otp_challenges WHERE email = $1', [existingUserEmail]);
    const reg = await request(configuredApp)
      .post('/api/auth/register')
      .send({ email: existingUserEmail, password: 'Password123', fullName: 'Existing User' });
    assert.equal(reg.status, 201);

    const reqRes = await request(configuredApp)
      .post('/api/auth/email-otp/request')
      .send({ email: existingUserEmail });
    assert.equal(reqRes.status, 200);

    const wrongOtp = capturedEmailOtp === '111111' ? '222222' : '111111';
    for (let attempt = 1; attempt <= 4; attempt++) {
      const bad = await request(configuredApp)
        .post('/api/auth/email-otp/verify')
        .send({ email: existingUserEmail, otp: wrongOtp });
      assert.equal(bad.status, 401);
      assert.equal(bad.body.code, 'OTP_INVALID');
      assert.equal(bad.body.remainingAttempts, 5 - attempt);
    }

    // 5th failed attempt hits max attempts lockout
    const lockout = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: existingUserEmail, otp: wrongOtp });
    assert.equal(lockout.status, 429);
    assert.equal(lockout.body.code, 'OTP_MAX_ATTEMPTS');

    // Even the real OTP is now blocked on that challenge
    const blockedGood = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: existingUserEmail, otp: capturedEmailOtp });
    assert.equal(blockedGood.status, 429);
    assert.equal(blockedGood.body.code, 'OTP_MAX_ATTEMPTS');

    // Expired OTP rejection
    await query(
      `UPDATE email_otp_challenges SET expires_at = NOW() - INTERVAL '1 minute', attempts = 0 WHERE email = $1`,
      [existingUserEmail]
    );
    const expiredRes = await request(configuredApp)
      .post('/api/auth/email-otp/verify')
      .send({ email: existingUserEmail, otp: capturedEmailOtp });
    assert.equal(expiredRes.status, 400);
    assert.equal(expiredRes.body.code, 'OTP_EXPIRED');

    // Rate limit max 5 requests per 15 min window
    await query('DELETE FROM email_otp_challenges WHERE email = $1', [existingUserEmail]);
    for (let i = 0; i < 5; i++) {
      await query(
        `INSERT INTO email_otp_challenges (email, otp_hash, expires_at, consumed_at, created_at)
         VALUES ($1, 'dummyhash', NOW() + INTERVAL '5 minutes', NOW(), NOW() - INTERVAL '2 minutes')`,
        [existingUserEmail]
      );
    }
    const rateLimited = await request(configuredApp)
      .post('/api/auth/email-otp/request')
      .send({ email: existingUserEmail });
    assert.equal(rateLimited.status, 429);
    assert.equal(rateLimited.body.code, 'OTP_RATE_LIMITED');
  });

  it('verifies Google Sign-In tokens, links existing verified email accounts safely, and rejects invalid/expired tokens', async () => {
    const existingRow = await query<{ id: string }>(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [existingUserEmail]
    );
    const existingId = existingRow.rows[0].id;

    // Invalid token rejected
    const badGoogle = await request(configuredApp)
      .post('/api/auth/google')
      .send({ idToken: 'forged-google-id-token-value' });
    assert.equal(badGoogle.status, 401);
    assert.equal(badGoogle.body.code, 'GOOGLE_TOKEN_INVALID');

    // Expired token rejected
    const expGoogle = await request(configuredApp)
      .post('/api/auth/google')
      .send({ idToken: 'expired-google-token' });
    assert.equal(expGoogle.status, 401);
    assert.equal(expGoogle.body.code, 'GOOGLE_TOKEN_EXPIRED');

    // Safe linking with existing email account preserves user.id
    const linkRes = await request(configuredApp)
      .post('/api/auth/google')
      .send({ idToken: 'valid-existing-email-google-token' });
    assert.equal(linkRes.status, 200);
    assert.equal(linkRes.body.authProvider, 'google');
    assert.equal(linkRes.body.user.id, existingId);
    assert.equal(linkRes.body.user.emailVerified, true);

    // Creating a new Google passenger account
    const newGoogleRes = await request(configuredApp)
      .post('/api/auth/google')
      .send({ idToken: 'valid-new-google-token', preferredLanguage: 'gu' });
    assert.equal(newGoogleRes.status, 200);
    assert.ok(newGoogleRes.body.token);
    assert.equal(newGoogleRes.body.user.email, googleOnlyEmail);
    assert.equal(newGoogleRes.body.user.fullName, 'Aarav Patel');
    assert.equal(newGoogleRes.body.user.preferredLanguage, 'gu');
  });
});
