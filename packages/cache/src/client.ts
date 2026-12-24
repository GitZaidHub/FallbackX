import Redis from 'ioredis';
import {
  sanitizeErrorMessage,
  withTimeout,
  type DependencyHealth,
  type HealthProbe,
} from '@fallbackx/shared';

export interface RedisClientOptions {
  url: string;
  connectTimeoutMs: number;
  onError?: (error: Error) => void;
}

export interface RedisPingExecutor {
  status: string;
  connect(): Promise<void>;
  ping(): Promise<string>;
}

export interface RedisClient {
  readonly client: Redis;
  readonly healthProbe: HealthProbe;
  ping(timeoutMs: number): Promise<DependencyHealth>;
  close(): Promise<void>;
}

export function createRedisHealthProbe(
  executor: RedisPingExecutor,
  name = 'redis',
): HealthProbe {
  return {
    name,
    async check(timeoutMs: number): Promise<DependencyHealth> {
      const startedAt = performance.now();
      const checkedAt = new Date().toISOString();

      try {
        const executePing = async (): Promise<void> => {
          if (executor.status === 'wait') {
            await executor.connect();
          }
          const reply = await executor.ping();
          if (reply !== 'PONG') {
            throw new Error(`Unexpected Redis PING response: ${reply}`);
          }
        };

        await withTimeout(executePing(), timeoutMs, name);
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

export function createRedisClient(options: RedisClientOptions): RedisClient {
  const client = new Redis(options.url, {
    lazyConnect: true,
    enableReadyCheck: true,
    // Fail fast instead of queuing unbounded operations while Redis is unreachable.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: options.connectTimeoutMs,
    retryStrategy: (attempt: number) => Math.min(attempt * 200, 2000),
  });

  client.on('error', (error: Error) => {
    options.onError?.(error);
  });

  const healthProbe = createRedisHealthProbe(client);
  let closed = false;

  return {
    client,
    healthProbe,
    ping(timeoutMs: number): Promise<DependencyHealth> {
      return healthProbe.check(timeoutMs);
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;

      if (client.status === 'wait' || client.status === 'end') {
        client.disconnect();
        return;
      }

      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}
