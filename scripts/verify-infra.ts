import 'dotenv/config';
import {createRedisClient} from '@fallbackx/cache';
import {loadConfig} from '@fallbackx/config';
import {createDatabaseClient} from '@fallbackx/database';
import {sanitizeErrorMessage} from '@fallbackx/shared';

async function verify(): Promise<void> {
  const config = loadConfig(process.env);
  const timeoutMs = config.gateway.healthcheckTimeoutMs;

  const db = createDatabaseClient({
    connectionString: config.database.url,
    poolMax: 2,
    connectTimeoutMs: config.database.connectTimeoutMs,
  });

  const redis = createRedisClient({
    url: config.redis.url,
    connectTimeoutMs: config.redis.connectTimeoutMs,
  });

  try {
    const [pgResult, redisResult] = await Promise.all([
      db.ping(timeoutMs),
      redis.ping(timeoutMs),
    ]);

    console.log(
      JSON.stringify(
        {
          postgresql: pgResult,
          redis: redisResult,
        },
        null,
        2,
      ),
    );

    if (pgResult.status !== 'up' || redisResult.status !== 'up') {
      process.exitCode = 1;
    }
  } finally {
    await Promise.allSettled([redis.close(), db.close()]);
  }
}

verify().catch((error: unknown) => {
  console.error('Infrastructure verification failed:', sanitizeErrorMessage(error));
  process.exit(1);
});
