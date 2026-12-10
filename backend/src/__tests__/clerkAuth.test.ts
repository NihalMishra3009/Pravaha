import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { createApp } from '../app';
import { runMigrations } from '../db/migrate';
import { pool, query } from '../db/pool';
import { signAuthToken, verifyRequestAuthToken } from '../middleware/auth';
import { setClerkAdapterForTests, verifyClerkJwtWithOptions } from '../middleware/clerkVerifier';
import { initSocketServer } from '../realtime/socketServer';

const app = createApp();

function makeFakeRs256Jwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid' })).toString(
    'base64url'
  );
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake-signature`;
}

function makeAlgNoneJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.`;
}

async function connectSocketIoRaw(port: number, token: string | null): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('Timed out waiting for Socket.IO handshake response'));
    }, 4000);

    ws.onmessage = (event) => {
      const msg = String(event.data);
      if (msg.startsWith('0')) {
        ws.send(token ? `40${JSON.stringify({ token })}` : '40');
        return;
      }
      if (msg.startsWith('40') || msg.startsWith('44')) {
        clearTimeout(timer);
        ws.close();
        resolve(msg);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('WebSocket transport error'));
    };
  });
}

describe('Phase 1 — Clerk Dual-Verifier Backend Bridge', () => {
  const clerkSubNew = 'user_clerk_new_001';
  const clerkSubExisting = 'user_clerk_existing_002';
  const clerkSubUnverified = 'user_clerk_unverified_003';
  const clerkSubAdmin = 'user_clerk_ops_004';
  const clerkSubConflict = 'user_clerk_conflict_005';
  const clerkSubLocalUnverifiedEmail = 'user_clerk_local_unverified_006';
  const clerkSubPhoneConflict = 'user_clerk_phone_conflict_007';

  const newEmail = 'clerk.new.passenger@example.com';
  const existingEmail = 'clerk.existing.passenger@example.com';
  const opsEmail = 'clerk.ops.admin@example.com';
  const localUnverifiedEmail = 'clerk.local.unverified@example.com';
  const phoneConflictEmail = 'clerk.phone.conflict@example.com';
  const conflictPhone = '+919876500111';

  let existingPassengerId = '';
  let opsAdminId = '';
  let localUnverifiedId = '';
  let phoneOwnerId = '';

  const validNewToken = makeFakeRs256Jwt({ sub: clerkSubNew });
  const validExistingToken = makeFakeRs256Jwt({ sub: clerkSubExisting });
  const validUnverifiedToken = makeFakeRs256Jwt({ sub: clerkSubUnverified });
  const validAdminToken = makeFakeRs256Jwt({ sub: clerkSubAdmin });
  const conflictClerkToken = makeFakeRs256Jwt({ sub: clerkSubConflict });
  const localUnverifiedToken = makeFakeRs256Jwt({ sub: clerkSubLocalUnverifiedEmail });
  const phoneConflictToken = makeFakeRs256Jwt({ sub: clerkSubPhoneConflict });
  const forgedRsToken = makeFakeRs256Jwt({ sub: 'forged_user' });

  let httpServer: http.Server | null = null;
  let port = 0;

  const cleanup = async () => {
    await query('DELETE FROM users WHERE clerk_user_id IN ($1, $2, $3, $4, $5, $6, $7)', [
      clerkSubNew,
      clerkSubExisting,
      clerkSubUnverified,
      clerkSubAdmin,
      clerkSubConflict,
      clerkSubLocalUnverifiedEmail,
      clerkSubPhoneConflict,
    ]);
    await query(
      'DELETE FROM users WHERE LOWER(email) IN (LOWER($1), LOWER($2), LOWER($3), LOWER($4), LOWER($5), LOWER($6))',
      [
        newEmail,
        existingEmail,
        opsEmail,
        localUnverifiedEmail,
        phoneConflictEmail,
        'existing.phone.owner@example.com',
      ]
    );
    await query('DELETE FROM users WHERE phone = $1', [conflictPhone]);
  };

  before(async () => {
    await runMigrations();
    await cleanup();

    const paxRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, full_name, is_guest, role, preferred_language)
       VALUES ($1, TRUE, 'Existing Passenger', FALSE, 'PASSENGER', 'en')
       RETURNING id`,
      [existingEmail]
    );
    existingPassengerId = paxRes.rows[0].id;

    const opsRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, full_name, is_guest, role, preferred_language)
       VALUES ($1, TRUE, 'Operations Controller', FALSE, 'OPERATIONS_ADMIN', 'en')
       RETURNING id`,
      [opsEmail]
    );
    opsAdminId = opsRes.rows[0].id;

    const unverifiedLocalRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, full_name, is_guest, role, preferred_language)
       VALUES ($1, FALSE, 'Unverified Local Password User', FALSE, 'PASSENGER', 'en')
       RETURNING id`,
      [localUnverifiedEmail]
    );
    localUnverifiedId = unverifiedLocalRes.rows[0].id;

    const phoneOwnerRes = await query<{ id: string }>(
      `INSERT INTO users (email, email_verified, phone, phone_verified, full_name, is_guest, role, preferred_language)
       VALUES ($1, TRUE, $2, TRUE, 'Existing Phone Owner', FALSE, 'PASSENGER', 'en')
       RETURNING id`,
      ['existing.phone.owner@example.com', conflictPhone]
    );
    phoneOwnerId = phoneOwnerRes.rows[0].id;

    setClerkAdapterForTests({
      isConfigured: () => true,
      verifyJwt: async (token: string) => {
        if (token === validNewToken) return { sub: clerkSubNew };
        if (token === validExistingToken) return { sub: clerkSubExisting };
        if (token === validUnverifiedToken) return { sub: clerkSubUnverified };
        if (token === validAdminToken) return { sub: clerkSubAdmin };
        if (token === conflictClerkToken) return { sub: clerkSubConflict };
        if (token === localUnverifiedToken) return { sub: clerkSubLocalUnverifiedEmail };
        if (token === phoneConflictToken) return { sub: clerkSubPhoneConflict };
        throw new Error('Invalid or expired Clerk token');
      },
      fetchUserProfile: async (clerkUserId: string) => {
        if (clerkUserId === clerkSubNew) {
          return {
            clerkUserId,
            verifiedEmail: newEmail,
            verifiedPhone: null,
            fullName: 'Meera Shah',
            authProvider: 'email',
          };
        }
        if (clerkUserId === clerkSubExisting) {
          return {
            clerkUserId,
            verifiedEmail: existingEmail,
            verifiedPhone: null,
            fullName: 'Existing Passenger',
            authProvider: 'google',
          };
        }
        if (clerkUserId === clerkSubUnverified) {
          // Simulates Clerk refusing to treat an unverified email as linkable identity
          return {
            clerkUserId,
            verifiedEmail: null,
            verifiedPhone: null,
            fullName: 'Unverified Attacker',
            authProvider: 'email',
          };
        }
        if (clerkUserId === clerkSubAdmin) {
          return {
            clerkUserId,
            verifiedEmail: opsEmail,
            verifiedPhone: null,
            fullName: 'Operations Controller',
            authProvider: 'email',
          };
        }
        if (clerkUserId === clerkSubConflict) {
          return {
            clerkUserId,
            verifiedEmail: existingEmail,
            verifiedPhone: null,
            fullName: 'Conflicting Clerk User',
            authProvider: 'google',
          };
        }
        if (clerkUserId === clerkSubLocalUnverifiedEmail) {
          return {
            clerkUserId,
            verifiedEmail: localUnverifiedEmail,
            verifiedPhone: null,
            fullName: 'Clerk Claiming Unverified Local Email',
            authProvider: 'email',
          };
        }
        if (clerkUserId === clerkSubPhoneConflict) {
          return {
            clerkUserId,
            verifiedEmail: phoneConflictEmail,
            verifiedPhone: conflictPhone,
            fullName: 'Clerk With Conflicting Phone',
            authProvider: 'email',
          };
        }
        throw new Error('Unknown Clerk user');
      },
    });

    httpServer = http.createServer(app);
    initSocketServer(httpServer);
    await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', resolve));
    port = (httpServer.address() as { port: number }).port;
  });

  after(async () => {
    setClerkAdapterForTests(null);
    await new Promise<void>((resolve) => {
      if (httpServer) httpServer.close(() => resolve());
      else resolve();
    });
    await cleanup();
    await pool.end();
  });

  it('rejects unsigned alg=none JWTs, forged RS256 Clerk tokens, and tampered HS256 tokens', async () => {
    const statusRes = await request(app).get('/api/auth/clerk/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.enabled, true);

    const noneRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${makeAlgNoneJwt({ userId: opsAdminId, role: 'OPERATIONS_ADMIN', isGuest: false })}`);
    assert.equal(noneRes.status, 401);

    const forgedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${forgedRsToken}`);
    assert.equal(forgedRes.status, 401);

    const wrongSecretHs = jwt.sign({ userId: opsAdminId, role: 'OPERATIONS_ADMIN', isGuest: false }, 'wrong-secret', {
      algorithm: 'HS256',
    });
    const wrongHsRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${wrongSecretHs}`);
    assert.equal(wrongHsRes.status, 401);
  });

  it('provisions new Clerk passengers with internal PostgreSQL UUIDs and reuses UUID on repeat calls', async () => {
    const first = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validNewToken}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.user.email, newEmail);
    assert.equal(first.body.user.fullName, 'Meera Shah');
    assert.equal(first.body.user.role, 'PASSENGER');
    assert.equal(first.body.user.isGuest, false);
    assert.notEqual(first.body.user.id, clerkSubNew);

    const second = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validNewToken}`);
    assert.equal(second.status, 200);
    assert.equal(second.body.user.id, first.body.user.id);
  });

  it('links existing verified email users cleanly while blocking unverified email account takeover and preserving RBAC', async () => {
    const linked = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validExistingToken}`);
    assert.equal(linked.status, 200);
    assert.equal(linked.body.user.id, existingPassengerId);
    assert.equal(linked.body.user.role, 'PASSENGER');

    // Unverified Clerk user must NEVER hijack existingPassengerId or opsAdminId
    const unverifiedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validUnverifiedToken}`);
    assert.equal(unverifiedRes.status, 200);
    assert.notEqual(unverifiedRes.body.user.id, existingPassengerId);
    assert.notEqual(unverifiedRes.body.user.id, opsAdminId);
    assert.equal(unverifiedRes.body.user.role, 'PASSENGER');

    // Passenger role remains forbidden from operations admin endpoints
    const paxOpsAttempt = await request(app)
      .get('/api/operations/trains')
      .set('Authorization', `Bearer ${validExistingToken}`);
    assert.equal(paxOpsAttempt.status, 403);

    // Existing DB OPERATIONS_ADMIN preserves authoritative DB role cleanly
    const opsAllowed = await request(app)
      .get('/api/operations/trains')
      .set('Authorization', `Bearer ${validAdminToken}`);
    assert.equal(opsAllowed.status, 200);
  });

  it('coexists cleanly with PRAVAHA Guest JWTs, legacy HS256 JWTs, and enforces Socket.IO dual verification', async () => {
    const guestRes = await request(app)
      .post('/api/auth/guest')
      .send({ preferredLanguage: 'en' });
    assert.equal(guestRes.status, 201);
    const guestToken = String(guestRes.body.token);

    const guestMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${guestToken}`);
    assert.equal(guestMe.status, 200);
    assert.equal(guestMe.body.user.isGuest, true);

    const legacyHs = signAuthToken({
      userId: existingPassengerId,
      role: 'PASSENGER',
      isGuest: false,
    });
    const legacyMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${legacyHs}`);
    assert.equal(legacyMe.status, 200);
    assert.equal(legacyMe.body.user.id, existingPassengerId);

    // Socket.IO rejects forged Clerk token & accepts valid Clerk token + Guest JWT
    const rejectedSock = await connectSocketIoRaw(port, forgedRsToken);
    assert.ok(rejectedSock.startsWith('44'));

    const clerkSock = await connectSocketIoRaw(port, validNewToken);
    assert.ok(clerkSock.startsWith('40'));

    const guestSock = await connectSocketIoRaw(port, guestToken);
    assert.ok(guestSock.startsWith('40'));

    // Cleanup guest row
    await query('DELETE FROM users WHERE id = $1', [guestRes.body.user.id]);
  });

  it('blocks conflicting Clerk IDs, unverified local email linking, and email+phone cross-account leakage', async () => {
    // 1. Conflicting clerk_user_id must NEVER hijack existingPassengerId already linked to clerkSubExisting
    const conflictRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${conflictClerkToken}`);
    assert.equal(conflictRes.status, 401);

    // 2. Existing local password account with email_verified = FALSE must NEVER be auto-linked
    const unverifiedLocalRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${localUnverifiedToken}`);
    assert.equal(unverifiedLocalRes.status, 401);
    const localDbCheck = await query<{ clerk_user_id: string | null }>(
      'SELECT clerk_user_id FROM users WHERE id = $1',
      [localUnverifiedId]
    );
    assert.equal(localDbCheck.rows[0].clerk_user_id, null);

    // 3. Phone conflict when email is verified & phone belongs to another existing account:
    //    must neither hijack phoneOwnerId nor copy conflictPhone onto the new account
    const phoneConflictRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${phoneConflictToken}`);
    assert.equal(phoneConflictRes.status, 200);
    assert.notEqual(phoneConflictRes.body.user.id, phoneOwnerId);
    assert.equal(phoneConflictRes.body.user.email, phoneConflictEmail);
    assert.equal(phoneConflictRes.body.user.phone, null);
  });

  it('enforces real cryptographic RS256 verification, strict alg allowlist, issuer, audience, azp, and exp', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwtKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const issuer = 'https://test.clerk.accounts.dev';
    const audience = 'pravaha-mobile-api';
    const azp = 'com.mahsrconnect.passenger';

    const validSigned = jwt.sign(
      { sub: 'user_real_rs256', iss: issuer, aud: audience, azp },
      privateKey,
      { algorithm: 'RS256', expiresIn: '5m', header: { alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' } as unknown as jwt.JwtHeader }
    );
    const verified = await verifyClerkJwtWithOptions(validSigned, {
      jwtKey: jwtKeyPem,
      issuer,
      audience: [audience],
      authorizedParties: [azp],
    });
    assert.equal(verified.sub, 'user_real_rs256');

    // Wrong issuer rejected
    const badIss = jwt.sign(
      { sub: 'user_real_rs256', iss: 'https://evil.clerk.accounts.dev', aud: audience, azp },
      privateKey,
      { algorithm: 'RS256', expiresIn: '5m', header: { alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' } as unknown as jwt.JwtHeader }
    );
    await assert.rejects(() =>
      verifyClerkJwtWithOptions(badIss, { jwtKey: jwtKeyPem, issuer })
    );

    // Trailing slash difference in issuer string accepted cleanly
    const verifiedWithTrailingSlash = await verifyClerkJwtWithOptions(validSigned, {
      jwtKey: jwtKeyPem,
      issuer: `${issuer}/`,
      audience: [audience],
      authorizedParties: [azp],
    });
    assert.equal(verifiedWithTrailingSlash.sub, 'user_real_rs256');

    // Missing aud rejected when audience enforcement is configured
    const missingAud = jwt.sign(
      { sub: 'user_real_rs256', iss: issuer, azp },
      privateKey,
      { algorithm: 'RS256', expiresIn: '5m', header: { alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' } as unknown as jwt.JwtHeader }
    );
    await assert.rejects(() =>
      verifyClerkJwtWithOptions(missingAud, {
        jwtKey: jwtKeyPem,
        issuer,
        audience: [audience],
      })
    );

    // Unauthorized azp rejected
    const badAzp = jwt.sign(
      { sub: 'user_real_rs256', iss: issuer, aud: audience, azp: 'https://evil.example.com' },
      privateKey,
      { algorithm: 'RS256', expiresIn: '5m', header: { alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' } as unknown as jwt.JwtHeader }
    );
    await assert.rejects(() =>
      verifyClerkJwtWithOptions(badAzp, {
        jwtKey: jwtKeyPem,
        authorizedParties: [azp],
      })
    );

    // Expired RS256 token rejected
    const expiredToken = jwt.sign(
      { sub: 'user_real_rs256', iss: issuer, aud: audience, azp },
      privateKey,
      { algorithm: 'RS256', expiresIn: '-60s', header: { alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' } as unknown as jwt.JwtHeader }
    );
    await assert.rejects(() =>
      verifyClerkJwtWithOptions(expiredToken, { jwtKey: jwtKeyPem, issuer })
    );

    // Non-RS256/384/512 alg rejected at router gatekeeper
    const esHeader = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT' })).toString('base64url');
    const esPayload = Buffer.from(JSON.stringify({ sub: 'user_real_rs256' })).toString('base64url');
    await assert.rejects(
      () => verifyRequestAuthToken(`${esHeader}.${esPayload}.sig`),
      /Unsupported JWT signing algorithm/
    );
  });
});
