import crypto from 'node:crypto';
import {z} from 'zod';

const postgresUrlSchema = z
  .string()
  .min(1, 'DATABASE_URL is required')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
    } catch {
      return false;
    }
  }, 'DATABASE_URL must use postgres:// or postgresql:// scheme');

const redisUrlSchema = z
  .string()
  .min(1, 'REDIS_URL is required')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'redis:' || parsed.protocol === 'rediss:';
    } catch {
      return false;
    }
  }, 'REDIS_URL must use redis:// or rediss:// scheme');

const optionalSecretSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.union([z.literal(''), z.string().min(32, 'Secret must be at least 32 characters')]))
  .optional();

const rawEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    SERVICE_NAME: z.string().min(1).default('fallbackx-gateway'),
    SERVICE_VERSION: z.string().min(1).default('0.2.0'),
    GATEWAY_HOST: z.string().min(1).default('0.0.0.0'),
    GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    REQUEST_BODY_LIMIT_BYTES: z.coerce
      .number()
      .int()
      .min(1024)
      .max(10 * 1024 * 1024)
      .default(1024 * 1024),
    CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
    HEALTHCHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(10000).default(2000),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
    DATABASE_URL: postgresUrlSchema,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(3000),
    REDIS_URL: redisUrlSchema,
    REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(3000),
    JWT_SECRET: optionalSecretSchema,
    API_KEY_PEPPER: optionalSecretSchema,
    JWT_EXPIRES_IN: z.string().min(1).default('1h'),
    JWT_ISSUER: z.string().min(1).default('fallbackx-gateway'),
    JWT_AUDIENCE: z.string().min(1).default('fallbackx-dashboard'),
    GROQ_API_KEY: z
      .string()
      .transform((value) => value.trim())
      .optional(),
    GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
    GROQ_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
    GEMINI_API_KEY: z
      .string()
      .transform((value) => value.trim())
      .optional(),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  })
  .superRefine((env, ctx) => {
    const origins = parseOrigins(env.CORS_ALLOWED_ORIGINS);
    if (env.NODE_ENV === 'production' && origins.includes('*')) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ALLOWED_ORIGINS'],
        message: 'Wildcard CORS origin (*) is forbidden in production',
      });
    }

    if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET is required in production (minimum 32 characters)',
      });
    }

    if (env.NODE_ENV === 'production' && !env.API_KEY_PEPPER) {
      ctx.addIssue({
        code: 'custom',
        path: ['API_KEY_PEPPER'],
        message: 'API_KEY_PEPPER is required in production (minimum 32 characters)',
      });
    }
  });

function parseOrigins(raw: string): string[] {
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

// Per-process ephemeral fallback secrets for local development/tests only.
// Never used in production (enforced by schema above).
const processJwtSecretFallback = crypto.randomBytes(32).toString('hex');
const processApiKeyPepperFallback = crypto.randomBytes(32).toString('hex');

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  serviceName: string;
  serviceVersion: string;
  gateway: {
    host: string;
    port: number;
    bodyLimitBytes: number;
    corsAllowedOrigins: string[];
    healthcheckTimeoutMs: number;
    shutdownTimeoutMs: number;
  };
  database: {
    url: string;
    poolMax: number;
    connectTimeoutMs: number;
  };
  redis: {
    url: string;
    connectTimeoutMs: number;
  };
  auth: {
    jwtSecret: string;
    jwtSecretEphemeral: boolean;
    jwtExpiresIn: string;
    jwtIssuer: string;
    jwtAudience: string;
    apiKeyPepper: string;
    apiKeyPepperEphemeral: boolean;
  };
  providers: {
    groq: {
      apiKey?: string;
      baseUrl: string;
      timeoutMs: number;
    };
    gemini: {
      apiKey?: string;
      timeoutMs: number;
    };
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = rawEnvSchema.safeParse(env);

  if (!result.success) {
    // Report field names and validation messages only; never echo raw values/secrets.
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const parsed = result.data;
  const jwtSecretEphemeral = !parsed.JWT_SECRET;
  const apiKeyPepperEphemeral = !parsed.API_KEY_PEPPER;

  return {
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    serviceName: parsed.SERVICE_NAME,
    serviceVersion: parsed.SERVICE_VERSION,
    gateway: {
      host: parsed.GATEWAY_HOST,
      port: parsed.GATEWAY_PORT,
      bodyLimitBytes: parsed.REQUEST_BODY_LIMIT_BYTES,
      corsAllowedOrigins: parseOrigins(parsed.CORS_ALLOWED_ORIGINS),
      healthcheckTimeoutMs: parsed.HEALTHCHECK_TIMEOUT_MS,
      shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    },
    database: {
      url: parsed.DATABASE_URL,
      poolMax: parsed.DATABASE_POOL_MAX,
      connectTimeoutMs: parsed.DATABASE_CONNECT_TIMEOUT_MS,
    },
    redis: {
      url: parsed.REDIS_URL,
      connectTimeoutMs: parsed.REDIS_CONNECT_TIMEOUT_MS,
    },
    auth: {
      jwtSecret: parsed.JWT_SECRET || processJwtSecretFallback,
      jwtSecretEphemeral,
      jwtExpiresIn: parsed.JWT_EXPIRES_IN,
      jwtIssuer: parsed.JWT_ISSUER,
      jwtAudience: parsed.JWT_AUDIENCE,
      apiKeyPepper: parsed.API_KEY_PEPPER || processApiKeyPepperFallback,
      apiKeyPepperEphemeral,
    },
    providers: {
      groq: {
        ...(parsed.GROQ_API_KEY ? {apiKey: parsed.GROQ_API_KEY} : {}),
        baseUrl: parsed.GROQ_BASE_URL,
        timeoutMs: parsed.GROQ_TIMEOUT_MS,
      },
      gemini: {
        ...(parsed.GEMINI_API_KEY ? {apiKey: parsed.GEMINI_API_KEY} : {}),
        timeoutMs: parsed.GEMINI_TIMEOUT_MS,
      },
    },
  };
}
