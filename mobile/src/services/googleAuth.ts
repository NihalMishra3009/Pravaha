import type * as GoogleSignInModule from '@react-native-google-signin/google-signin';
import { GoogleSignInClientError, resolveGoogleWebClientId } from './googleAuthErrors';

export { GoogleSignInClientError };

let configuredWebClientId: string | null = null;

function loadGoogleSigninSdk(): typeof GoogleSignInModule {
  try {
    // Lazy require prevents startup TurboModule crash if an older native APK connects to Metro
    return require('@react-native-google-signin/google-signin') as typeof GoogleSignInModule;
  } catch {
    throw new GoogleSignInClientError(
      'Native Google Sign-In module is not present in this build. Reinstall the updated Android APK.',
      'GOOGLE_NATIVE_UNAVAILABLE',
      'googleFailed'
    );
  }
}

function ensureGoogleConfigured(): typeof GoogleSignInModule {
  const webClientId = resolveGoogleWebClientId();
  if (!webClientId) {
    throw new GoogleSignInClientError(
      'Google Sign-In requires EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID to be configured.',
      'GOOGLE_NOT_CONFIGURED',
      'googleNotConfigured'
    );
  }
  const sdk = loadGoogleSigninSdk();
  if (configuredWebClientId !== webClientId) {
    sdk.GoogleSignin.configure({
      webClientId,
      offlineAccess: false,
      scopes: ['profile', 'email'],
    });
    configuredWebClientId = webClientId;
  }
  return sdk;
}

/** Runs the native Google Sign-In flow and returns a verifiable Google ID token. */
export async function requestGoogleIdToken(): Promise<string> {
  const sdk = ensureGoogleConfigured();
  const {
    GoogleSignin,
    isCancelledResponse,
    isErrorWithCode,
    isSuccessResponse,
    statusCodes,
  } = sdk;

  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();

    if (isCancelledResponse(response)) {
      throw new GoogleSignInClientError(
        'Google sign-in was cancelled.',
        'SIGN_IN_CANCELLED',
        'googleCancelled'
      );
    }

    if (!isSuccessResponse(response) || !response.data.idToken) {
      throw new GoogleSignInClientError(
        'Google Sign-In did not return a valid identity token.',
        'GOOGLE_NO_ID_TOKEN',
        'googleFailed'
      );
    }

    return response.data.idToken;
  } catch (err) {
    if (err instanceof GoogleSignInClientError) {
      throw err;
    }
    if (isErrorWithCode(err)) {
      if (err.code === statusCodes.SIGN_IN_CANCELLED) {
        throw new GoogleSignInClientError(
          'Google sign-in was cancelled.',
          err.code,
          'googleCancelled'
        );
      }
      if (err.code === statusCodes.IN_PROGRESS) {
        throw new GoogleSignInClientError(
          'Google sign-in is already in progress.',
          err.code,
          'googleInProgress'
        );
      }
      if (err.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
        throw new GoogleSignInClientError(
          'Google Play Services is unavailable or outdated on this device.',
          err.code,
          'googlePlayServices'
        );
      }
      throw new GoogleSignInClientError(
        err.message || 'Google authentication failed.',
        String(err.code || 'GOOGLE_FAILED'),
        'googleFailed'
      );
    }
    throw new GoogleSignInClientError(
      err instanceof Error ? err.message : 'Google authentication failed.',
      'GOOGLE_FAILED',
      'googleFailed'
    );
  }
}

export async function signOutGoogleSilently(): Promise<void> {
  try {
    if (configuredWebClientId) {
      const { GoogleSignin } = loadGoogleSigninSdk();
      await GoogleSignin.signOut();
    }
  } catch {
    // Ignore Google Sign-In cleanup errors on signOut
  }
}
