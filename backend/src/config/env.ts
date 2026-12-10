import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export const DEFAULT_JWT_SECRET = 'mahsr_dev_jwt_secret_change_in_production';
export const DEFAULT_QR_SIGNING_SECRET = 'mahsr_dev_qr_hmac_secret_change_in_production';
export const LOCAL_DEV_DATABASE_URL = 'postgresql://postgres@localhost:5432/mahsr_connect';

export function isRailwayRuntime(source: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(
    source.RAILWAY_ENVIRONMENT ||
      source.RAILWAY_ENVIRONMENT_ID ||
      source.RAILWAY_PROJECT_ID ||
      source.RAILWAY_SERVICE_ID
  );
}

export function resolveDatabaseUrl(source: NodeJS.ProcessEnv = process.env): string {
  const direct = (
    source.DATABASE_URL ||
    source.DATABASE_PRIVATE_URL ||
    source.DATABASE_PUBLIC_URL ||
    ''
  ).trim();
  if (direct) return direct;

  // Assemble from standard libpq variables if Railway/Postgres injected discrete PG* keys
  const pgHost = (source.PGHOST || '').trim();
  const pgDatabase = (source.PGDATABASE || '').trim();
  if (pgHost && pgDatabase) {
    const pgUser = encodeURIComponent((source.PGUSER || 'postgres').trim());
    const pgPassword = source.PGPASSWORD ? `:${encodeURIComponent(source.PGPASSWORD)}` : '';
    const pgPort = (source.PGPORT || '5432').trim();
    return `postgresql://${pgUser}${pgPassword}@${pgHost}:${pgPort}/${encodeURIComponent(pgDatabase)}`;
  }

  const nodeEnv = (source.NODE_ENV || 'development').trim();
  if (nodeEnv === 'production' || isRailwayRuntime(source)) {
    return '';
  }

  return LOCAL_DEV_DATABASE_URL;
}

export function isLocalDatabaseHost(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function resolveCorsOrigin(rawOrigin: string): string | string[] {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === '*') return '*';
  const list = trimmed
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return list.length <= 1 ? (list[0] ?? '*') : list;
}

export const env = {
  port: parseInt(process.env.PORT || '4000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: resolveCorsOrigin(process.env.CORS_ORIGIN || '*'),
  publicWebUrl: (process.env.PUBLIC_WEB_URL || '').trim(),
  databaseUrl: resolveDatabaseUrl(process.env),
  jwtSecret: process.env.JWT_SECRET || DEFAULT_JWT_SECRET,
  qrSigningSecret:
    process.env.QR_SIGNING_SECRET || DEFAULT_QR_SIGNING_SECRET,
  simulatorTickMs: parseInt(process.env.SIMULATOR_TICK_MS || '2000', 10),
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID || '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN || '',
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER || '',
  msg91AuthKey: process.env.MSG91_AUTH_KEY || '',
  msg91TemplateId: process.env.MSG91_TEMPLATE_ID || '',
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || 'mahsr-connect-eb0b5',
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  firebaseServiceAccountPath:
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    '',
  emailProvider: (process.env.EMAIL_PROVIDER || '').trim().toLowerCase(),
  resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
  brevoApiKey: (process.env.BREVO_API_KEY || '').trim(),
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: (process.env.SMTP_USER || '').trim(),
  smtpPass: process.env.SMTP_PASS || '',
  emailFrom: (process.env.EMAIL_FROM || '').trim(),
  emailFromName: (process.env.EMAIL_FROM_NAME || 'PRAVAHA').trim(),
  googleClientIds: (
    process.env.GOOGLE_CLIENT_IDS ||
    process.env.GOOGLE_WEB_CLIENT_ID ||
    ''
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  clerkPublishableKey: (process.env.CLERK_PUBLISHABLE_KEY || '').trim(),
  clerkSecretKey: (process.env.CLERK_SECRET_KEY || '').trim(),
  clerkJwtKey: (process.env.CLERK_JWT_KEY || '').trim(),
  clerkIssuer: (process.env.CLERK_ISSUER || '').trim(),
  clerkAudience: (process.env.CLERK_JWT_AUDIENCE || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  clerkAuthorizedParties: (process.env.CLERK_AUTHORIZED_PARTIES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
};

/**
 * Prevents production startup when cryptographic signing secrets are missing,
 * left at development defaults, or shorter than 32 characters.
 */
export function assertSecureProductionConfig(
  config: Partial<typeof env> & { nodeEnv: string; jwtSecret: string; qrSigningSecret: string } = env
): void {
  const onRailway = isRailwayRuntime();
  if (config.nodeEnv !== 'production' && !onRailway) return;

  const issues: string[] = [];
  const dbUrl = (config.databaseUrl || '').trim();
  if (!dbUrl) {
    issues.push(
      'DATABASE_URL is missing or empty. Set DATABASE_URL (for example Railway reference ${{Postgres.DATABASE_URL}}) in backend service variables'
    );
  } else if (dbUrl.includes('${{')) {
    issues.push(
      'DATABASE_URL contains an unresolved template placeholder (${{...}}). Re-link your PostgreSQL service variable in Railway'
    );
  } else if (onRailway && isLocalDatabaseHost(dbUrl)) {
    issues.push(
      'DATABASE_URL resolves to localhost inside Railway; configure it to reference the Railway PostgreSQL service rather than localhost/127.0.0.1'
    );
  }

  if (config.nodeEnv === 'production') {
    if (!config.jwtSecret || config.jwtSecret === DEFAULT_JWT_SECRET || config.jwtSecret.length < 32) {
      issues.push('JWT_SECRET must be explicitly set to a strong secret (>= 32 characters) in production');
    }
    if (
      !config.qrSigningSecret ||
      config.qrSigningSecret === DEFAULT_QR_SIGNING_SECRET ||
      config.qrSigningSecret.length < 32
    ) {
      issues.push('QR_SIGNING_SECRET must be explicitly set to a strong secret (>= 32 characters) in production');
    }
  }

  if (issues.length > 0) {
    throw new Error(`[Security] Production startup blocked: ${issues.join('; ')}`);
  }

  if (config.nodeEnv === 'production' && config.corsOrigin === '*') {
    console.warn(
      '[Security] Warning: CORS_ORIGIN is set to "*" in production. Configure explicit allowed origins before public launch.'
    );
  }
}
