import pino, {type Logger, type LoggerOptions} from 'pino';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface CreateLoggerOptions {
  level: LogLevel;
  service: string;
  environment: string;
}

export const REDACTED_LOG_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'password',
  'secret',
  'token',
  'apiKey',
  'api_key',
  'rawKey',
  'secretKey',
  'keyHash',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'databaseUrl',
  'redisUrl',
  'DATABASE_URL',
  'REDIS_URL',
  'JWT_SECRET',
  'API_KEY_PEPPER',
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'messages',
  '*.messages',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.api_key',
  '*.rawKey',
  '*.secretKey',
  '*.keyHash',
  '*.passwordHash',
  '*.authorization',
];

export function buildLoggerOptions(options: CreateLoggerOptions): LoggerOptions {
  return {
    level: options.level,
    base: {
      service: options.service,
      env: options.environment,
    },
    redact: {
      paths: REDACTED_LOG_PATHS,
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };
}

export function createLogger(options: CreateLoggerOptions): Logger {
  return pino(buildLoggerOptions(options));
}
