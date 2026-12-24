import {describe, expect, it} from 'vitest';
import {loadConfig} from '@fallbackx/config';

const BASE_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://fallbackx:super_secret_pw@localhost:5432/fallbackx',
  REDIS_URL: 'redis://:super_secret_redis@localhost:6379/0',
};

describe('loadConfig', () => {
  it('loads valid environment configuration with safe defaults', () => {
    const config = loadConfig(BASE_ENV);

    expect(config.nodeEnv).toBe('test');
    expect(config.logLevel).toBe('info');
    expect(config.gateway.host).toBe('0.0.0.0');
    expect(config.gateway.port).toBe(4000);
    expect(config.gateway.bodyLimitBytes).toBe(1024 * 1024);
    expect(config.gateway.corsAllowedOrigins).toEqual(['http://localhost:3000']);
    expect(config.database.poolMax).toBe(10);
  });

  it('parses comma-separated CORS origins cleanly', () => {
    const config = loadConfig({
      ...BASE_ENV,
      CORS_ALLOWED_ORIGINS: ' https://app.example.com , http://localhost:3000 ,, ',
    });

    expect(config.gateway.corsAllowedOrigins).toEqual([
      'https://app.example.com',
      'http://localhost:3000',
    ]);
  });

  it('rejects invalid DATABASE_URL schemes without echoing secrets', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        DATABASE_URL: 'mysql://admin:very_secret_token@localhost:3306/db',
      }),
    ).toThrowError(/DATABASE_URL/);

    try {
      loadConfig({
        ...BASE_ENV,
        DATABASE_URL: 'mysql://admin:very_secret_token@localhost:3306/db',
      });
    } catch (error) {
      expect(error instanceof Error ? error.message : '').not.toContain('very_secret_token');
    }
  });

  it('rejects invalid REDIS_URL schemes', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        REDIS_URL: 'http://localhost:6379',
      }),
    ).toThrowError(/REDIS_URL/);
  });

  it('forbids wildcard CORS origin in production', () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        NODE_ENV: 'production',
        CORS_ALLOWED_ORIGINS: '*',
      }),
    ).toThrowError(/Wildcard CORS/);
  });

  it('fails when required variables are missing', () => {
    expect(() => loadConfig({NODE_ENV: 'development'})).toThrowError(
      /Invalid environment configuration/,
    );
  });
});
