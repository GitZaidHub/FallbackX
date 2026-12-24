import 'dotenv/config';
import {createRedisClient} from '@fallbackx/cache';
import {loadConfig} from '@fallbackx/config';
import {
  ApiKeyService,
  AuthService,
  LLMOrchestrator,
  ProjectService,
  RoutingPolicyService,
} from '@fallbackx/core';
import {
  DrizzleApiKeyRepository,
  DrizzleAuditLogRepository,
  DrizzleProjectRepository,
  DrizzleRoutingPolicyRepository,
  DrizzleUserRepository,
  createDatabaseClient,
  createDrizzleDatabase,
} from '@fallbackx/database';
import {GeminiProvider, GroqProvider, ProviderRegistry} from '@fallbackx/providers';
import {createLogger, sanitizeErrorMessage} from '@fallbackx/shared';
import {buildGatewayApp} from './app';

async function start(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = createLogger({
    level: config.logLevel,
    service: config.serviceName,
    environment: config.nodeEnv,
  });

  if (config.auth.jwtSecretEphemeral) {
    logger.warn('JWT_SECRET is unset; using ephemeral in-memory secret for development');
  }
  if (config.auth.apiKeyPepperEphemeral) {
    logger.warn('API_KEY_PEPPER is unset; using ephemeral in-memory pepper for development');
  }
  if (!config.providers.groq.apiKey) {
    logger.warn('GROQ_API_KEY is unset; Groq completion requests will return 503 until configured');
  }
  if (!config.providers.gemini.apiKey) {
    logger.warn('GEMINI_API_KEY is unset; Gemini completion requests will return 503 until configured');
  }

  const db = createDatabaseClient({
    connectionString: config.database.url,
    poolMax: config.database.poolMax,
    connectTimeoutMs: config.database.connectTimeoutMs,
    onError: (error) => {
      logger.error({err: sanitizeErrorMessage(error)}, 'PostgreSQL pool error');
    },
  });

  const redis = createRedisClient({
    url: config.redis.url,
    connectTimeoutMs: config.redis.connectTimeoutMs,
    onError: (error) => {
      logger.error({err: sanitizeErrorMessage(error)}, 'Redis client error');
    },
  });

  const drizzleDb = createDrizzleDatabase(db.pool);
  const userRepository = new DrizzleUserRepository(drizzleDb);
  const projectRepository = new DrizzleProjectRepository(drizzleDb);
  const apiKeyRepository = new DrizzleApiKeyRepository(drizzleDb);
  const auditLogRepository = new DrizzleAuditLogRepository(drizzleDb);
  const routingPolicyRepository = new DrizzleRoutingPolicyRepository(drizzleDb);

  const authService = new AuthService({
    userRepository,
    auditLogRepository,
    jwt: {
      secret: config.auth.jwtSecret,
      expiresIn: config.auth.jwtExpiresIn,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    },
  });

  const projectService = new ProjectService({
    projectRepository,
    auditLogRepository,
  });

  const apiKeyService = new ApiKeyService({
    apiKeyRepository,
    projectRepository,
    auditLogRepository,
    projectService,
    apiKeyPepper: config.auth.apiKeyPepper,
  });

  const providerRegistry = new ProviderRegistry();
  providerRegistry.register(
    new GroqProvider({
      ...(config.providers.groq.apiKey ? {apiKey: config.providers.groq.apiKey} : {}),
      baseUrl: config.providers.groq.baseUrl,
      defaultTimeoutMs: config.providers.groq.timeoutMs,
      allowInsecureHttp: config.nodeEnv !== 'production',
    }),
  );
  providerRegistry.register(
    new GeminiProvider({
      ...(config.providers.gemini.apiKey ? {apiKey: config.providers.gemini.apiKey} : {}),
      defaultTimeoutMs: config.providers.gemini.timeoutMs,
    }),
  );

  const routingPolicyService = new RoutingPolicyService({
    routingPolicyRepository,
    projectService,
    auditLogRepository,
    providerRegistry,
  });

  const orchestrator = new LLMOrchestrator({
    providerRegistry,
    routingPolicyService,
  });

  const app = await buildGatewayApp({
    config,
    probes: [db.healthProbe, redis.healthProbe],
    services: {
      authService,
      projectService,
      apiKeyService,
      providerRegistry,
      routingPolicyService,
      orchestrator,
    },
  });

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info({signal}, 'Graceful shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.fatal({timeoutMs: config.gateway.shutdownTimeoutMs}, 'Forced exit after shutdown timeout');
      process.exit(1);
    }, config.gateway.shutdownTimeoutMs);
    forceTimer.unref();

    try {
      await app.close();
      await Promise.allSettled([redis.close(), db.close()]);
      clearTimeout(forceTimer);
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      clearTimeout(forceTimer);
      logger.error({err: sanitizeErrorMessage(error)}, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    host: config.gateway.host,
    port: config.gateway.port,
  });

  // Perform initial non-blocking connectivity check and log honest startup status.
  const [pgHealth, redisHealth] = await Promise.all([
    db.ping(config.gateway.healthcheckTimeoutMs),
    redis.ping(config.gateway.healthcheckTimeoutMs),
  ]);

  logger.info(
    {
      host: config.gateway.host,
      port: config.gateway.port,
      dependencies: {
        postgresql: pgHealth.status,
        redis: redisHealth.status,
      },
    },
    'FallbackX gateway listening',
  );
}

start().catch((error: unknown) => {
  console.error('Failed to start FallbackX gateway:', sanitizeErrorMessage(error));
  process.exit(1);
});
