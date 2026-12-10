import { Pool, PoolClient, PoolConfig, QueryResult, QueryResultRow } from 'pg';
import { env } from '../config/env';

/** Determines PostgreSQL SSL settings safely without breaking Railway internal networking. */
export function resolvePgSslConfig(
  connectionString: string,
  source: NodeJS.ProcessEnv = process.env
): false | { rejectUnauthorized: boolean } {
  const override = (source.DATABASE_SSL || '').trim().toLowerCase();
  if (override === 'false' || override === '0' || override === 'disable') {
    return false;
  }
  if (override === 'true' || override === '1' || override === 'require') {
    return { rejectUnauthorized: false };
  }
  if ((source.PGSSLMODE || '').trim().toLowerCase() === 'require') {
    return { rejectUnauthorized: false };
  }

  if (!connectionString) return false;
  try {
    const parsed = new URL(connectionString);
    const sslMode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    const sslFlag = (parsed.searchParams.get('ssl') || '').toLowerCase();
    if (sslMode === 'disable' || sslFlag === 'false' || sslFlag === '0') {
      return false;
    }
    if (
      sslFlag === 'true' ||
      sslFlag === '1' ||
      sslMode === 'require' ||
      sslMode === 'no-verify' ||
      sslMode === 'verify-ca' ||
      sslMode === 'verify-full'
    ) {
      return { rejectUnauthorized: false };
    }

    const host = parsed.hostname.toLowerCase();
    // Railway public TCP proxy and external cloud Postgres instances require TLS
    if (host.endsWith('.rlwy.net') || host.endsWith('.neon.tech') || host.endsWith('.supabase.co')) {
      return { rejectUnauthorized: false };
    }
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.railway.internal') ||
      host.endsWith('.internal') ||
      !host.includes('.')
    ) {
      return false;
    }
    return source.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false;
  } catch {
    return false;
  }
}

export function describeDatabaseTarget(
  connectionString: string,
  source: NodeJS.ProcessEnv = process.env
): string {
  if (!connectionString) return 'host=UNCONFIGURED';
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname || 'unknown';
    const port = parsed.port || '5432';
    const dbName = parsed.pathname.replace(/^\//, '') || 'postgres';
    const ssl = resolvePgSslConfig(connectionString, source) ? 'enabled' : 'disabled';
    return `host=${host} port=${port} db=${dbName} ssl=${ssl}`;
  } catch {
    return 'host=INVALID_URL';
  }
}

export function createPgClientConfig(connectionString: string = env.databaseUrl): PoolConfig {
  const ssl = resolvePgSslConfig(connectionString);
  return {
    connectionString: connectionString || undefined,
    ...(ssl ? { ssl } : {}),
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
  };
}

export const pool = new Pool(createPgClientConfig(env.databaseUrl));

pool.on('error', (err) => {
  console.error('[PostgreSQL] Unexpected idle client error:', err.message);
});

export async function verifyDatabaseConnection(): Promise<void> {
  if (!env.databaseUrl) {
    throw new Error(
      '[PostgreSQL] Cannot connect: DATABASE_URL is not configured. Ensure DATABASE_URL is set in service environment variables.'
    );
  }
  const target = describeDatabaseTarget(env.databaseUrl);
  try {
    await pool.query('SELECT 1');
    console.log(`[PostgreSQL] Connected (${target})`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[PostgreSQL] Connectivity check failed (${target}): ${message}`);
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  return pool.query<T>(text, params);
}

type PostCommitHook = () => Promise<void> | void;
const postCommitHooksMap = new WeakMap<PoolClient, PostCommitHook[]>();

/** Registers a callback to execute strictly after the surrounding DB transaction commits. */
export function registerPostCommitHook(client: PoolClient, hook: PostCommitHook): void {
  const existing = postCommitHooksMap.get(client) ?? [];
  existing.push(hook);
  postCommitHooksMap.set(client, existing);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let committed = false;
  let hooks: PostCommitHook[] = [];
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    committed = true;
    hooks = postCommitHooksMap.get(client) ?? [];
    postCommitHooksMap.delete(client);
    return result;
  } catch (error) {
    postCommitHooksMap.delete(client);
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    if (committed && hooks.length > 0) {
      for (const hook of hooks) {
        try {
          await hook();
        } catch (hookErr) {
          console.error('[Transaction] Post-commit hook failed:', (hookErr as Error).message);
        }
      }
    }
  }
}

/** Runs a transaction with automatic retry on PostgreSQL deadlocks (40P01) or serialization failures (40001). */
export async function withTransactionRetry<T>(
  fn: (client: PoolClient) => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTransaction(fn);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if ((code === '40P01' || code === '40001') && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 8 * attempt));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Transaction retry exhausted');
}
