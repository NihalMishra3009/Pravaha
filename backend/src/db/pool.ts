import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { env } from '../config/env';

export const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: 10000,
});

pool.on('error', (err) => {
  console.error('[PostgreSQL] Unexpected idle client error:', err.message);
});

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
