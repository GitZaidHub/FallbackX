import {Pool, type PoolConfig} from 'pg';
import {
  sanitizeErrorMessage,
  withTimeout,
  type DependencyHealth,
  type HealthProbe,
} from '@fallbackx/shared';

export interface DatabaseClientOptions {
  connectionString: string;
  poolMax: number;
  connectTimeoutMs: number;
  onError?: (error: Error) => void;
}

export interface QueryExecutor {
  query(text: string): Promise<{rows: unknown[]}>;
  end(): Promise<void>;
}

export interface DatabaseClient {
  readonly pool: Pool;
  readonly healthProbe: HealthProbe;
  ping(timeoutMs: number): Promise<DependencyHealth>;
  close(): Promise<void>;
}

export function createDatabaseHealthProbe(
  executor: Pick<QueryExecutor, 'query'>,
  name = 'postgresql',
): HealthProbe {
  return {
    name,
    async check(timeoutMs: number): Promise<DependencyHealth> {
      const startedAt = performance.now();
      const checkedAt = new Date().toISOString();

      try {
        await withTimeout(executor.query('SELECT 1 AS ok'), timeoutMs, name);
        return {
          status: 'up',
          latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
          checkedAt,
        };
      } catch (error) {
        return {
          status: 'down',
          latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
          checkedAt,
          error: sanitizeErrorMessage(error),
        };
      }
    },
  };
}

export function createDatabaseClient(options: DatabaseClientOptions): DatabaseClient {
  const poolConfig: PoolConfig = {
    connectionString: options.connectionString,
    max: options.poolMax,
    connectionTimeoutMillis: options.connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    allowExitOnIdle: true,
  };

  const pool = new Pool(poolConfig);

  // Prevent unhandled error events on idle clients from terminating the process.
  pool.on('error', (error: Error) => {
    options.onError?.(error);
  });

  const healthProbe = createDatabaseHealthProbe(pool);
  let closed = false;

  return {
    pool,
    healthProbe,
    ping(timeoutMs: number): Promise<DependencyHealth> {
      return healthProbe.check(timeoutMs);
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      await pool.end();
    },
  };
}
