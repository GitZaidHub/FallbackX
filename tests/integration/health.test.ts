import {afterEach, describe, expect, it} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {loadConfig} from '@fallbackx/config';
import type {HealthProbe} from '@fallbackx/shared';
import {buildGatewayApp} from '../../apps/gateway/src/app';

function createTestConfig() {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ALLOWED_ORIGINS: 'https://dashboard.fallbackx.local',
    DATABASE_URL: 'postgresql://fallbackx:test_pw@localhost:5432/fallbackx_test',
    REDIS_URL: 'redis://:test_pw@localhost:6379/0',
  });
}

function makeProbe(name: string, status: 'up' | 'down', error?: string): HealthProbe {
  return {
    name,
    check: async () => ({
      status,
      latencyMs: 1.5,
      checkedAt: new Date().toISOString(),
      ...(error ? {error} : {}),
    }),
  };
}

describe('FallbackX gateway health endpoints', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('GET /v1/health/live returns 200 ok with security and request-id headers', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [makeProbe('postgresql', 'down', 'offline')],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/health/live',
      headers: {'x-request-id': 'req_trace_01'},
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe('req_trace_01');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');

    const body = response.json();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('fallbackx-gateway');
    expect(body.requestId).toBe('req_trace_01');
  });

  it('replaces unsafe x-request-id headers with a generated UUID', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [],
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/health/live',
      headers: {'x-request-id': 'bad header value with spaces'},
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).not.toBe('bad header value with spaces');
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('GET /v1/health and /v1/health/ready return 200 when all dependencies are up', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [makeProbe('postgresql', 'up'), makeProbe('redis', 'up')],
    });

    for (const path of ['/v1/health', '/v1/health/ready']) {
      const response = await app.inject({method: 'GET', url: path});
      expect(response.statusCode).toBe(200);

      const body = response.json();
      expect(body.status).toBe('ok');
      expect(body.dependencies.postgresql.status).toBe('up');
      expect(body.dependencies.redis.status).toBe('up');
    }
  });

  it('returns 503 degraded when one dependency is down', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [
        makeProbe('postgresql', 'up'),
        makeProbe('redis', 'down', 'ECONNREFUSED'),
      ],
    });

    const response = await app.inject({method: 'GET', url: '/v1/health'});
    expect(response.statusCode).toBe(503);

    const body = response.json();
    expect(body.status).toBe('degraded');
    expect(body.dependencies.postgresql.status).toBe('up');
    expect(body.dependencies.redis.status).toBe('down');
    expect(body.dependencies.redis.error).toBe('ECONNREFUSED');
  });

  it('returns 503 unavailable when all dependencies are down', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [
        makeProbe('postgresql', 'down', 'ECONNREFUSED'),
        makeProbe('redis', 'down', 'ECONNREFUSED'),
      ],
    });

    const response = await app.inject({method: 'GET', url: '/v1/health/ready'});
    expect(response.statusCode).toBe(503);
    expect(response.json().status).toBe('unavailable');
  });

  it('contains unexpected probe exceptions without failing the route', async () => {
    const throwingProbe: HealthProbe = {
      name: 'redis',
      check: async () => {
        throw new Error('secret connection detail');
      },
    };

    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [makeProbe('postgresql', 'up'), throwingProbe],
    });

    const response = await app.inject({method: 'GET', url: '/v1/health'});
    expect(response.statusCode).toBe(503);

    const body = response.json();
    expect(body.status).toBe('degraded');
    expect(body.dependencies.redis.status).toBe('down');
    expect(body.dependencies.redis.error).toBe('Health probe execution failed');
    expect(response.body).not.toContain('secret connection detail');
  });

  it('enforces CORS allowlist and returns consistent 404 envelope', async () => {
    app = await buildGatewayApp({
      config: createTestConfig(),
      probes: [],
    });

    const allowed = await app.inject({
      method: 'GET',
      url: '/v1/health/live',
      headers: {origin: 'https://dashboard.fallbackx.local'},
    });
    expect(allowed.headers['access-control-allow-origin']).toBe(
      'https://dashboard.fallbackx.local',
    );

    const blocked = await app.inject({
      method: 'GET',
      url: '/v1/health/live',
      headers: {origin: 'https://evil.example.com'},
    });
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();

    const notFound = await app.inject({method: 'GET', url: '/v1/does-not-exist'});
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().error.code).toBe('NOT_FOUND');
  });
});
