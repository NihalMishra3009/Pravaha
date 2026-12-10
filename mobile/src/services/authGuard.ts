/** Returns true when a path targets an unauthenticated or public credential exchange route. */
export function isPublicAuthEndpoint(path: string): boolean {
  return (
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/auth/register') ||
    path.startsWith('/api/auth/guest') ||
    path.startsWith('/api/auth/email-otp/') ||
    path.startsWith('/api/auth/google') ||
    path.startsWith('/api/auth/firebase-phone') ||
    path.startsWith('/api/auth/otp/')
  );
}

/** Determines whether an HTTP error response should trigger automatic session logout on mobile. */
export function shouldTriggerUnauthorizedLogout(params: {
  status: number;
  hadToken: boolean;
  path: string;
}): boolean {
  return params.status === 401 && params.hadToken && !isPublicAuthEndpoint(params.path);
}
