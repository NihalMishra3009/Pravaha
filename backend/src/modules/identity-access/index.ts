export { default as authRouter, createAuthRouter, type OtpDeps } from './auth.routes';
export { authService, AuthService, AuthServiceError, serializeUser, normalizePhoneE164 } from './auth.service';
export { authRepository, AuthRepository } from './auth.repository';
export {
  FirebaseVerificationError,
  getFirebaseAuthStatus,
  verifyFirebasePhoneIdToken,
  type VerifiedFirebasePhone,
} from './firebaseAuth';
export {
  getConfiguredEmailProvider,
  isEmailProviderConfigured,
  sendOtpEmail,
  EmailNotConfiguredError,
  type EmailProviderName,
} from './emailProvider';
export {
  getGoogleAuthStatus,
  GoogleVerificationError,
  verifyGoogleIdToken,
  type VerifiedGoogleIdentity,
} from './googleAuth';
export {
  getConfiguredSmsProvider,
  isSmsProviderConfigured,
  sendOtpSms,
  SmsNotConfiguredError,
  type SmsProviderName,
} from './smsProvider';
