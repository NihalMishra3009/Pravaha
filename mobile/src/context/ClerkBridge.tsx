import { ClerkProvider, useAuth, useSSO } from '@clerk/expo';
import { useSignIn, useSignUp } from '@clerk/expo/legacy';
import { tokenCache } from '@clerk/expo/token-cache';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import React, { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import { Platform } from 'react-native';
import { logAuthStage } from '../services/authDiagnostics';
import {
  ClerkAuthFlowError,
  extractClerkErrorDetails,
  resolveClerkPublishableKey,
} from '../services/clerkConfig';

if (Platform.OS !== 'web') {
  try {
    WebBrowser.maybeCompleteAuthSession();
  } catch {
    // Safe fallback in headless/non-UI runtimes
  }
}

export interface ClerkBridgeContextValue {
  clerkEnabled: boolean;
  isLoaded: boolean;
  isSignedIn: boolean;
  clerkUserId: string | null;
  getToken: (forceRefresh?: boolean) => Promise<string | null>;
  signOut: () => Promise<void>;
  requestEmailOtp: (email: string) => Promise<void>;
  verifyEmailOtp: (params: {
    code: string;
    fullName?: string;
  }) => Promise<{ token: string | null }>;
  signInWithGoogle: () => Promise<{ cancelled: boolean; token: string | null }>;
}

const defaultDisabledBridge: ClerkBridgeContextValue = {
  clerkEnabled: false,
  isLoaded: true,
  isSignedIn: false,
  clerkUserId: null,
  getToken: async () => null,
  signOut: async () => {},
  requestEmailOtp: async () => {
    throw new Error('Clerk authentication is not configured (missing EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).');
  },
  verifyEmailOtp: async () => {
    throw new Error('Clerk authentication is not configured (missing EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).');
  },
  signInWithGoogle: async () => {
    throw new Error('Clerk authentication is not configured (missing EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY).');
  },
};

const ClerkBridgeContext = createContext<ClerkBridgeContextValue>(defaultDisabledBridge);

async function resolveFreshClerkToken(
  getTokenFn: (opts?: { skipCache?: boolean }) => Promise<string | null>
): Promise<string | null> {
  const retryDelaysMs = [0, 150, 300];
  for (const delayMs of retryDelaysMs) {
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    const token = await getTokenFn({ skipCache: true }).catch(() => null);
    if (token) return token;
  }
  return null;
}

const ClerkActiveBridge: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isLoaded, isSignedIn, userId, getToken: clerkGetToken, signOut: clerkSignOut } =
    useAuth();
  const { isLoaded: signInLoaded, signIn, setActive: setSignInActive } = useSignIn();
  const { isLoaded: signUpLoaded, signUp, setActive: setSignUpActive } = useSignUp();
  const { startSSOFlow } = useSSO();

  const otpFlowRef = useRef<'signIn' | 'signUp' | null>(null);
  const latestGetTokenRef = useRef(clerkGetToken);
  latestGetTokenRef.current = clerkGetToken;

  const getToken = useCallback(async (forceRefresh?: boolean): Promise<string | null> => {
    try {
      return await latestGetTokenRef.current(forceRefresh ? { skipCache: true } : undefined);
    } catch {
      return null;
    }
  }, []);

  const signOut = useCallback(async () => {
    otpFlowRef.current = null;
    try {
      await clerkSignOut();
    } catch {
      // Ignore Clerk sign-out errors when offline
    }
  }, [clerkSignOut]);

  const requestEmailOtp = useCallback(
    async (emailInput: string) => {
      const email = emailInput.trim().toLowerCase();
      if (!signInLoaded || !signUpLoaded || !signIn || !signUp) {
        throw new Error('Authentication SDK is still initializing. Please try again.');
      }

      if (isSignedIn) {
        await clerkSignOut().catch(() => {});
      }

      try {
        const signInAttempt = await signIn.create({ identifier: email });
        const emailFactor = signInAttempt.supportedFirstFactors?.find(
          (f) => f.strategy === 'email_code'
        );
        if (!emailFactor || !('emailAddressId' in emailFactor)) {
          throw new Error(
            'Email verification code sign-in is not enabled on this Clerk instance.'
          );
        }
        await signInAttempt.prepareFirstFactor({
          strategy: 'email_code',
          emailAddressId: emailFactor.emailAddressId,
        });
        otpFlowRef.current = 'signIn';
      } catch (err) {
        const { code } = extractClerkErrorDetails(err);
        if (code !== 'form_identifier_not_found') {
          throw err;
        }
        const signUpAttempt = await signUp.create({ emailAddress: email });
        await signUpAttempt.prepareEmailAddressVerification({ strategy: 'email_code' });
        otpFlowRef.current = 'signUp';
      }
    },
    [isSignedIn, clerkSignOut, signInLoaded, signUpLoaded, signIn, signUp]
  );

  const verifyEmailOtp = useCallback(
    async (params: { code: string; fullName?: string }): Promise<{ token: string | null }> => {
      const { code, fullName } = params;
      if (!signInLoaded || !signUpLoaded || !signIn || !signUp) {
        throw new Error('Authentication SDK is still initializing. Please try again.');
      }

      if (otpFlowRef.current === 'signIn') {
        const result = await signIn.attemptFirstFactor({
          strategy: 'email_code',
          code,
        });
        if (result.status !== 'complete' || !result.createdSessionId) {
          throw new Error(`Email verification incomplete (${result.status ?? 'unknown'}).`);
        }
        if (setSignInActive) {
          await setSignInActive({ session: result.createdSessionId });
        }
        const token = await resolveFreshClerkToken(latestGetTokenRef.current);
        return { token };
      }

      let result = await signUp.attemptEmailAddressVerification({ code });
      if (result.status === 'missing_requirements') {
        const trimmed = fullName?.trim() || '';
        const parts = trimmed.split(/\s+/).filter(Boolean);
        const firstName = parts[0];
        const lastName = parts.length > 1 ? parts.slice(1).join(' ') : undefined;
        const needsName =
          result.missingFields.includes('first_name') ||
          result.missingFields.includes('last_name');
        if (needsName && firstName) {
          result = await signUp.update({
            ...(result.missingFields.includes('first_name') ? { firstName } : {}),
            ...(result.missingFields.includes('last_name') && lastName ? { lastName } : {}),
          });
        }
      }

      if (result.status !== 'complete' || !result.createdSessionId) {
        const missing =
          result.missingFields && result.missingFields.length > 0
            ? `: missing ${result.missingFields.join(', ')}`
            : '';
        throw new Error(`Account setup incomplete${missing}`);
      }

      if (setSignUpActive) {
        await setSignUpActive({ session: result.createdSessionId });
      }
      const token = await resolveFreshClerkToken(latestGetTokenRef.current);
      return { token };
    },
    [signInLoaded, signUpLoaded, signIn, signUp, setSignInActive, setSignUpActive]
  );

  const signInWithGoogle = useCallback(async (): Promise<{
    cancelled: boolean;
    token: string | null;
  }> => {
    logAuthStage('login_initiated', 'clerk_google');
    if (isSignedIn) {
      await clerkSignOut().catch(() => {});
    }

    const redirectUrl = AuthSession.makeRedirectUri({
      scheme: 'pravaha',
      path: 'sso-callback',
    });

    const result = await startSSOFlow({
      strategy: 'oauth_google',
      redirectUrl,
    });

    const authType = result.authSessionResult?.type ?? 'none';
    let hasNonce = false;
    if (
      result.authSessionResult &&
      'url' in result.authSessionResult &&
      typeof result.authSessionResult.url === 'string'
    ) {
      try {
        hasNonce = new URL(result.authSessionResult.url).searchParams.has('rotating_token_nonce');
      } catch {
        hasNonce = false;
      }
      logAuthStage('provider_callback_received', 'clerk_google', {
        callbackType: authType,
        hasNonce,
      });
    }

    if (!result.createdSessionId) {
      if (result.authSessionResult && result.authSessionResult.type !== 'success') {
        logAuthStage('auth_failed', 'clerk_google', {
          category: 'provider_cancellation',
          code: result.authSessionResult.type,
        });
        return { cancelled: true, token: null };
      }
      if (result.signUp?.status === 'missing_requirements') {
        const missing = result.signUp.missingFields.join(', ');
        throw new ClerkAuthFlowError(
          `Clerk account setup requires optional sign-up fields (${missing}). Disable required ${missing} at sign-up in Clerk Dashboard so Google OAuth can finish.`,
          'oauth_configuration_failure',
          'MISSING_SIGNUP_REQUIREMENTS'
        );
      }
      if (authType === 'success' && !hasNonce) {
        throw new ClerkAuthFlowError(
          'Google OAuth callback returned without a Clerk session nonce. Verify redirect URL pravaha://sso-callback in Clerk Dashboard.',
          'redirect_mismatch',
          'REDIRECT_MISSING_NONCE'
        );
      }
      throw new ClerkAuthFlowError(
        'Google sign-in did not complete.',
        'oauth_configuration_failure',
        'SSO_NO_SESSION'
      );
    }

    logAuthStage('google_account_selection_completed', 'clerk_google');
    logAuthStage('credential_exchange_completed', 'clerk_google', {
      signInStatus: result.signIn?.status ?? null,
      signUpStatus: result.signUp?.status ?? null,
    });

    if (result.setActive) {
      await result.setActive({ session: result.createdSessionId });
    }
    const token = await resolveFreshClerkToken(latestGetTokenRef.current);
    logAuthStage('id_token_obtained', 'clerk_google', {
      sessionReady: Boolean(token),
    });
    if (!token) {
      throw new ClerkAuthFlowError(
        'Clerk session activated but failed to obtain a session token. Please try again.',
        'backend_verification_failure',
        'EMPTY_SESSION_TOKEN'
      );
    }
    return { cancelled: false, token };
  }, [isSignedIn, clerkSignOut, startSSOFlow]);

  const value = useMemo<ClerkBridgeContextValue>(
    () => ({
      clerkEnabled: true,
      isLoaded: Boolean(isLoaded),
      isSignedIn: Boolean(isSignedIn),
      clerkUserId: userId ?? null,
      getToken,
      signOut,
      requestEmailOtp,
      verifyEmailOtp,
      signInWithGoogle,
    }),
    [
      isLoaded,
      isSignedIn,
      userId,
      getToken,
      signOut,
      requestEmailOtp,
      verifyEmailOtp,
      signInWithGoogle,
    ]
  );

  return <ClerkBridgeContext.Provider value={value}>{children}</ClerkBridgeContext.Provider>;
};

export const ClerkAuthRoot: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const publishableKey = resolveClerkPublishableKey();
  if (!publishableKey) {
    return (
      <ClerkBridgeContext.Provider value={defaultDisabledBridge}>
        {children}
      </ClerkBridgeContext.Provider>
    );
  }

  return (
    <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache}>
      <ClerkActiveBridge>{children}</ClerkActiveBridge>
    </ClerkProvider>
  );
};

export function useClerkBridge(): ClerkBridgeContextValue {
  return useContext(ClerkBridgeContext);
}
