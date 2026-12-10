export type AuthDiagnosticStage =
  | 'login_initiated'
  | 'google_account_selection_completed'
  | 'provider_callback_received'
  | 'credential_exchange_completed'
  | 'id_token_obtained'
  | 'backend_verification_started'
  | 'backend_verification_completed'
  | 'passenger_identity_resolved'
  | 'session_persisted'
  | 'auth_context_updated'
  | 'navigation_completed'
  | 'auth_failed';

export type AuthFailureCategory =
  | 'oauth_configuration_failure'
  | 'redirect_mismatch'
  | 'provider_cancellation'
  | 'network_failure'
  | 'backend_verification_failure'
  | 'passenger_identity_mapping_failure'
  | 'session_persistence_failure'
  | 'navigation_failure'
  | 'unknown_failure';

export interface AuthDiagnosticEntry {
  timestamp: string;
  stage: AuthDiagnosticStage;
  provider: 'clerk_google' | 'clerk_email_otp' | 'guest' | 'session';
  category?: AuthFailureCategory;
  code?: string;
  detail?: string;
}

const SENSITIVE_KEY_PATTERN = /(token|secret|password|private|key|email|phone|authorization)/i;

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    if (typeof val === 'string') {
      // Strip query params/fragments or JWT-looking strings defensively
      clean[key] = val.includes('eyJ') ? '[redacted-jwt]' : val.split('?')[0].slice(0, 160);
    } else if (typeof val === 'number' || typeof val === 'boolean' || val === null) {
      clean[key] = val;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** Emits structured, secret-free authentication diagnostics at each stage. */
export function logAuthStage(
  stage: AuthDiagnosticStage,
  provider: AuthDiagnosticEntry['provider'],
  meta?: Record<string, unknown> & { category?: AuthFailureCategory; code?: string; detail?: string }
): AuthDiagnosticEntry {
  const entry: AuthDiagnosticEntry = {
    timestamp: new Date().toISOString(),
    stage,
    provider,
    ...(meta?.category ? { category: meta.category } : {}),
    ...(meta?.code ? { code: meta.code } : {}),
    ...(meta?.detail ? { detail: meta.detail } : {}),
  };

  const safeExtra = sanitizeMeta(meta);
  if (typeof __DEV__ === 'undefined' || __DEV__ || stage === 'auth_failed') {
    console.info('[AuthDiag]', JSON.stringify(safeExtra ? { ...entry, meta: safeExtra } : entry));
  }
  return entry;
}

/** Classifies Clerk/backend/network failures into distinguishable non-secret categories. */
export function classifyAuthFailure(err: unknown): {
  category: AuthFailureCategory;
  code?: string;
} {
  if (err && typeof err === 'object' && 'category' in err) {
    const explicit = (err as { category?: unknown }).category;
    if (typeof explicit === 'string') {
      const code =
        'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      return { category: explicit as AuthFailureCategory, code };
    }
  }

  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : '';

  const status =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : undefined;

  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : undefined;

  if (/cancel|dismiss/i.test(message) || code === 'SIGN_IN_CANCELLED') {
    return { category: 'provider_cancellation', code };
  }
  if (/redirect|rotating_token_nonce|callback/i.test(message)) {
    return { category: 'redirect_mismatch', code };
  }
  if (/missing_requirements|not configured|publishable|oauth/i.test(message)) {
    return { category: 'oauth_configuration_failure', code };
  }
  if (status === 408 || /network|fetch|timed out|offline|unreachable|timeout/i.test(message) || code === 'REQUEST_TIMEOUT') {
    return { category: 'network_failure', code: code ?? (status ? String(status) : undefined) };
  }
  if (status === 401 || status === 403 || /jwt|token|verification|expired|unauthorized/i.test(message)) {
    return { category: 'backend_verification_failure', code: code ?? (status ? String(status) : undefined) };
  }
  if (/conflict|identity|provision|unverified/i.test(message)) {
    return { category: 'passenger_identity_mapping_failure', code: code ?? (status ? String(status) : undefined) };
  }
  if (/storage|securestore|persist/i.test(message)) {
    return { category: 'session_persistence_failure', code };
  }
  return { category: 'unknown_failure', code: code ?? (status ? String(status) : undefined) };
}
