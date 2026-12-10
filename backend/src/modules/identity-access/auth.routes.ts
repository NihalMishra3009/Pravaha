import {
  emailOtpRequestSchema,
  emailOtpVerifySchema,
  firebasePhoneSchema,
  googleAuthSchema,
  guestSchema,
  loginSchema,
  otpRequestSchema,
  otpVerifySchema,
  preferencesSchema,
  registerSchema,
} from '@pravaha/contracts/schemas';
import { NextFunction, Response, Router } from 'express';
import { requireAuth } from '../../middleware/auth';
import { getClerkAuthStatus } from '../../middleware/clerkVerifier';
import { AuthServiceError, authService } from './auth.service';
import {
  getConfiguredEmailProvider,
  isEmailProviderConfigured,
  sendOtpEmail,
} from './emailProvider';
import {
  FirebaseVerificationError,
  getFirebaseAuthStatus,
  VerifiedFirebasePhone,
  verifyFirebasePhoneIdToken,
} from './firebaseAuth';
import {
  getGoogleAuthStatus,
  GoogleVerificationError,
  VerifiedGoogleIdentity,
  verifyGoogleIdToken,
} from './googleAuth';
import {
  getConfiguredSmsProvider,
  isSmsProviderConfigured,
  sendOtpSms,
} from './smsProvider';

export interface OtpDeps {
  isConfigured?: () => boolean;
  getProviderName?: () => string;
  sendSms?: (phoneE164: string, otpCode: string) => Promise<void>;
  verifyFirebaseIdToken?: (idToken: string) => Promise<VerifiedFirebasePhone>;
  getFirebaseStatus?: () => {
    enabled: boolean;
    projectId: string;
    revocationCheckEnabled: boolean;
  };
  isEmailConfigured?: () => boolean;
  getEmailProviderName?: () => string;
  sendEmailOtp?: (email: string, otpCode: string, expiryMinutes: number) => Promise<void>;
  verifyGoogleIdToken?: (idToken: string) => Promise<VerifiedGoogleIdentity>;
  getGoogleStatus?: () => { enabled: boolean };
}

function handleAuthError(err: unknown, res: Response, next: NextFunction) {
  if (err instanceof AuthServiceError) {
    res.status(err.status).json(err.payload);
    return;
  }
  if (err instanceof FirebaseVerificationError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof GoogleVerificationError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  next(err);
}

/** Builds the identity & authentication router with injectable email, SMS, Google & Firebase adapters. */
export function createAuthRouter(otpDeps: OtpDeps = {}): Router {
  const isSmsConfiguredFn = otpDeps.isConfigured ?? isSmsProviderConfigured;
  const getSmsProviderFn = otpDeps.getProviderName ?? getConfiguredSmsProvider;
  const sendSmsFn = otpDeps.sendSms ?? sendOtpSms;
  const verifyFirebase = otpDeps.verifyFirebaseIdToken ?? verifyFirebasePhoneIdToken;
  const firebaseStatusFn = otpDeps.getFirebaseStatus ?? getFirebaseAuthStatus;
  const isEmailConfiguredFn = otpDeps.isEmailConfigured ?? isEmailProviderConfigured;
  const getEmailProviderFn = otpDeps.getEmailProviderName ?? getConfiguredEmailProvider;
  const sendEmailFn = otpDeps.sendEmailOtp ?? sendOtpEmail;
  const verifyGoogle = otpDeps.verifyGoogleIdToken ?? verifyGoogleIdToken;
  const googleStatusFn = otpDeps.getGoogleStatus ?? getGoogleAuthStatus;
  const router = Router();

  router.post('/register', async (req, res, next) => {
    try {
      const body = registerSchema.parse(req.body);
      const result = await authService.registerPassenger(body);
      res.status(201).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const body = loginSchema.parse(req.body);
      const result = await authService.login(body.email, body.password);
      res.json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.post('/guest', async (req, res, next) => {
    try {
      const body = guestSchema.parse(req.body ?? {});
      const result = await authService.createGuestSession(body);
      res.status(201).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const user = await authService.getCurrentUser(req.user!.userId);
      res.json({ user });
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.patch('/preferences', requireAuth, async (req, res, next) => {
    try {
      const body = preferencesSchema.parse(req.body);
      const user = await authService.updatePreferences(req.user!.userId, body);
      res.json({ user });
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.get('/otp/status', (_req, res) => {
    res.json({
      smsConfigured: isSmsConfiguredFn(),
      provider: getSmsProviderFn(),
    });
  });

  router.post('/otp/request', async (req, res, next) => {
    try {
      const body = otpRequestSchema.parse(req.body);
      const result = await authService.requestOtp(body.phone, isSmsConfiguredFn, sendSmsFn);
      res.status(200).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.get('/email-otp/status', (_req, res) => {
    res.json({
      emailConfigured: isEmailConfiguredFn(),
      provider: getEmailProviderFn(),
    });
  });

  router.post('/email-otp/request', async (req, res, next) => {
    try {
      const body = emailOtpRequestSchema.parse(req.body);
      const result = await authService.requestEmailOtp(
        body.email,
        isEmailConfiguredFn,
        sendEmailFn
      );
      res.status(200).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.post('/email-otp/verify', async (req, res, next) => {
    try {
      const body = emailOtpVerifySchema.parse(req.body);
      const result = await authService.verifyEmailOtp(body);
      res.status(200).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.get('/google/status', (_req, res) => {
    res.json(googleStatusFn());
  });

  router.get('/clerk/status', (_req, res) => {
    res.json(getClerkAuthStatus());
  });

  router.post('/google', async (req, res, next) => {
    try {
      const body = googleAuthSchema.parse(req.body);
      const verified = await verifyGoogle(body.idToken);
      const result = await authService.findOrCreateGoogleUserSession({
        googleSub: verified.googleSub,
        email: verified.email,
        fullName: verified.fullName,
        preferredLanguage: body.preferredLanguage,
      });
      res.status(200).json({
        ...result,
        authProvider: 'google',
      });
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.post('/otp/verify', async (req, res, next) => {
    try {
      const body = otpVerifySchema.parse(req.body);
      const result = await authService.verifyOtp(body);
      res.status(200).json(result);
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  router.get('/firebase/status', (_req, res) => {
    res.json(firebaseStatusFn());
  });

  router.post('/firebase-phone', async (req, res, next) => {
    try {
      const body = firebasePhoneSchema.parse(req.body);
      const verified = await verifyFirebase(body.idToken);
      const cleanedPhone = verified.phoneNumber.replace(/[\s()-]/g, '').trim();

      if (!/^\+[1-9]\d{6,14}$/.test(cleanedPhone)) {
        res.status(400).json({
          error: 'Verified Firebase phone number is not in valid E.164 format.',
          code: 'INVALID_PHONE_NUMBER',
        });
        return;
      }

      const result = await authService.findOrCreatePhoneUserSession({
        phone: cleanedPhone,
        fullName: body.fullName,
        preferredLanguage: body.preferredLanguage,
      });

      res.status(200).json({
        ...result,
        authProvider: 'firebase',
      });
    } catch (err) {
      handleAuthError(err, res, next);
    }
  });

  return router;
}

export default createAuthRouter();
