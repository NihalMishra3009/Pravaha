import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  FirebasePhoneAuthError,
  mapFirebaseAuthCode,
  normalizeFirebaseErrorCode,
} from '../services/firebaseAuthErrors';
import { GoogleSignInClientError, resolveGoogleWebClientId } from '../services/googleAuthErrors';
import {
  extractClerkErrorDetails,
  mapClerkErrorMessage,
  resolveClerkPublishableKey,
} from '../services/clerkConfig';
import { classifyAuthFailure, logAuthStage } from '../services/authDiagnostics';

describe('Firebase Auth Error Normalization & Splash Stability Guards', () => {
  it('normalizes native Android, uppercase, and prefixed Firebase error codes accurately', () => {
    assert.equal(normalizeFirebaseErrorCode('app-not-authorized'), 'auth/app-not-authorized');
    assert.equal(normalizeFirebaseErrorCode('ERROR_INVALID_PHONE_NUMBER'), 'auth/invalid-phone-number');
    assert.equal(normalizeFirebaseErrorCode('auth/invalid-app-credential'), 'auth/invalid-app-credential');
    assert.equal(normalizeFirebaseErrorCode(''), 'auth/unknown');

    assert.equal(mapFirebaseAuthCode('auth/app-not-authorized'), 'firebaseAppCheckFailed');
    assert.equal(mapFirebaseAuthCode('invalid-app-credential'), 'firebaseAppCheckFailed');
    assert.equal(mapFirebaseAuthCode('auth/billing-not-enabled'), 'firebaseBillingNotEnabled');
    assert.equal(mapFirebaseAuthCode('auth/web-context-cancelled'), 'firebaseVerificationCancelled');
    assert.equal(mapFirebaseAuthCode('auth/timeout'), 'firebaseNetworkFailed');
    assert.equal(mapFirebaseAuthCode('ERROR_SESSION_EXPIRED'), 'firebaseCodeExpired');
    assert.equal(mapFirebaseAuthCode('auth/internal-error'), 'genericAuthFailed');

    const err = new FirebasePhoneAuthError('Internal', 'auth/internal-error', 'genericAuthFailed');
    assert.equal(err.firebaseCode, 'auth/internal-error');
    assert.equal(err.translationKey, 'genericAuthFailed');
  });

  it('enforces bounded request timeouts in apiClient and non-blocking splash hydration ceilings', () => {
    const apiClientSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/apiClient.ts'),
      'utf8'
    );
    const appContextSrc = fs.readFileSync(
      path.resolve(__dirname, '../context/AppContext.tsx'),
      'utf8'
    );
    const splashOverlaySrc = fs.readFileSync(
      path.resolve(__dirname, '../components/LaunchSplashOverlay.tsx'),
      'utf8'
    );

    assert.ok(apiClientSrc.includes('AbortController'));
    assert.ok(apiClientSrc.includes('REQUEST_TIMEOUT'));
    assert.ok(appContextSrc.includes('maxHydrationTimer'));
    assert.ok(appContextSrc.includes('if (hasCachedUser)'));
    assert.ok(splashOverlaySrc.includes('hardTimeout'));
  });

  it('finalizes auth screen with Email OTP, Google Sign-In, Guest access, and zero Apple Sign-In', () => {
    const onboardingSrc = fs.readFileSync(
      path.resolve(__dirname, '../screens/SplashOnboardingScreen.tsx'),
      'utf8'
    );
    assert.ok(onboardingSrc.includes("t('welcome.continueEmail')"));
    assert.ok(onboardingSrc.includes("t('welcome.continueGoogle')"));
    assert.ok(onboardingSrc.includes("t('welcome.continueGuest')"));
    assert.equal(/apple/i.test(onboardingSrc), false);

    const googleErr = new GoogleSignInClientError('Cancelled', 'SIGN_IN_CANCELLED', 'googleCancelled');
    assert.equal(googleErr.errorKey, 'googleCancelled');
    assert.equal(typeof resolveGoogleWebClientId(), 'string');
  });

  it('wires Clerk Expo token cache, dynamic token providers, and error normalization cleanly', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../App.tsx'), 'utf8');
    const clerkBridgeSrc = fs.readFileSync(
      path.resolve(__dirname, '../context/ClerkBridge.tsx'),
      'utf8'
    );
    const apiClientSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/apiClient.ts'),
      'utf8'
    );
    const realtimeCoreSrc = fs.readFileSync(
      path.resolve(__dirname, '../services/realtimeCore.ts'),
      'utf8'
    );

    assert.ok(appSrc.includes('ClerkAuthRoot'));
    assert.ok(clerkBridgeSrc.includes('@clerk/expo/token-cache'));
    assert.ok(clerkBridgeSrc.includes('tokenCache={tokenCache}'));
    assert.ok(apiClientSrc.includes('setTokenProvider'));
    assert.ok(apiClientSrc.includes('retriedWithFreshToken'));
    assert.ok(realtimeCoreSrc.includes('setTokenProvider'));
    assert.ok(realtimeCoreSrc.includes('auth: (cb) =>'));

    assert.equal(typeof resolveClerkPublishableKey(), 'string');
    const parsed = extractClerkErrorDetails({
      errors: [{ code: 'form_code_incorrect', longMessage: 'Incorrect verification code' }],
    });
    assert.equal(parsed.code, 'form_code_incorrect');
    assert.equal(
      mapClerkErrorMessage(
        { errors: [{ code: 'verification_expired' }] },
        (k) => k
      ),
      'auth.errors.otpExpired'
    );
    assert.equal(
      mapClerkErrorMessage(new Error('Network request failed'), (k) => k),
      'auth.errors.firebaseNetworkFailed'
    );
  });

  it('isolates pravaha:// and clerk:// hosted-callback intent filters in AndroidManifest.xml', () => {
    const manifest = fs.readFileSync(
      path.resolve(__dirname, '../../android/app/src/main/AndroidManifest.xml'),
      'utf8'
    );
    const intentFilterBlocks = manifest.match(/<intent-filter[\s\S]*?<\/intent-filter>/g) ?? [];
    const pravahaFilter = intentFilterBlocks.find((block) =>
      block.includes('android:scheme="pravaha"')
    );
    const clerkFilter = intentFilterBlocks.find((block) =>
      block.includes('android:scheme="clerk"')
    );

    assert.ok(pravahaFilter, 'pravaha:// deep-link intent-filter must exist');
    assert.ok(clerkFilter, 'clerk:// hosted-callback intent-filter must exist');
    assert.equal(
      pravahaFilter.includes('android:host='),
      false,
      'pravaha:// intent-filter must NOT share android:host with clerk hosted-callback'
    );
    assert.notEqual(pravahaFilter, clerkFilter);
  });

  it('classifies auth failures distinctly, scrubs tokens/PII from diagnostics, and guards Clerk sync races', () => {
    assert.equal(
      classifyAuthFailure(new Error('redirectUrl missing rotating_token_nonce')).category,
      'redirect_mismatch'
    );
    assert.equal(
      classifyAuthFailure(new Error('Clerk signUp missing_requirements')).category,
      'oauth_configuration_failure'
    );
    assert.equal(
      classifyAuthFailure(new Error('User dismiss')).category,
      'provider_cancellation'
    );
    assert.equal(
      classifyAuthFailure({ status: 408, message: 'Request timed out' }).category,
      'network_failure'
    );
    assert.equal(
      classifyAuthFailure({ status: 401, message: 'Unauthorized' }).category,
      'backend_verification_failure'
    );

    const originalInfo = console.info;
    const captured: string[] = [];
    console.info = (...args: unknown[]) => {
      captured.push(args.map(String).join(' '));
    };
    try {
      logAuthStage('id_token_obtained', 'clerk_google', {
        idToken: 'eyJhbGciOiJSUzI1NiJ9.secret.payload',
        email: 'secret@example.com',
        sessionReady: true,
      });
    } finally {
      console.info = originalInfo;
    }
    assert.equal(captured.length, 1);
    assert.equal(captured[0].includes('eyJhbGciOiJSUzI1NiJ9'), false);
    assert.equal(captured[0].includes('secret@example.com'), false);
    assert.ok(captured[0].includes('"sessionReady":true'));

    const appContextSrc = fs.readFileSync(
      path.resolve(__dirname, '../context/AppContext.tsx'),
      'utf8'
    );
    const profileSrc = fs.readFileSync(
      path.resolve(__dirname, '../screens/ProfileSettingsScreen.tsx'),
      'utf8'
    );
    assert.ok(appContextSrc.includes('interactiveClerkAuthRef'));
    assert.ok(appContextSrc.includes('clerkSyncPromiseRef'));
    assert.ok(profileSrc.includes('[user?.email, user?.phone].filter(Boolean)'));
  });
});
