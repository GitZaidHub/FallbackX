import {describe, expect, it} from 'vitest';
import {createRedisHealthProbe} from '@fallbackx/cache';
import {createDatabaseHealthProbe} from '@fallbackx/database';
import {sanitizeErrorMessage} from '@fallbackx/shared';

describe('sanitizeErrorMessage', () => {
  it('redacts credentials in PostgreSQL URLs, Redis URLs, and Bearer tokens', () => {
    const raw = new Error(
      'Failed connecting to postgresql://user:mySecretPass@db:5432/app and redis://:redisPass@cache:6379 with Bearer tok_12345.abc',
    );
    const sanitized = sanitizeErrorMessage(raw);

    expect(sanitized).not.toContain('mySecretPass');
    expect(sanitized).not.toContain('redisPass');
    expect(sanitized).not.toContain('tok_12345');
    expect(sanitized).toContain('[REDACTED]');
  });
});

describe('createDatabaseHealthProbe', () => {
  it('returns status up when SELECT 1 succeeds', async () => {
    const probe = createDatabaseHealthProbe({
      query: async () => ({rows: [{ok: 1}]}),
    });

    const result = await probe.check(500);
    expect(result.status).toBe('up');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.error).toBeUndefined();
  });

  it('returns status down with redacted message on query failure', async () => {
    const probe = createDatabaseHealthProbe({
      query: async () => {
        throw new Error('connect ECONNREFUSED postgresql://u:pw123@127.0.0.1:5432/db');
      },
    });

    const result = await probe.check(500);
    expect(result.status).toBe('down');
    expect(result.error).toBeDefined();
    expect(result.error).not.toContain('pw123');
  });

  it('times out slow queries cleanly', async () => {
    const probe = createDatabaseHealthProbe({
      query: () => new Promise(() => undefined),
    });

    const result = await probe.check(40);
    expect(result.status).toBe('down');
    expect(result.error).toContain('timed out');
  });
});

describe('createRedisHealthProbe', () => {
  it('connects lazily when status is wait and reports up on PONG', async () => {
    let connectCalled = false;
    const probe = createRedisHealthProbe({
      status: 'wait',
      connect: async () => {
        connectCalled = true;
      },
      ping: async () => 'PONG',
    });

    const result = await probe.check(500);
    expect(connectCalled).toBe(true);
    expect(result.status).toBe('up');
  });

  it('returns status down when reply is not PONG', async () => {
    const probe = createRedisHealthProbe({
      status: 'ready',
      connect: async () => undefined,
      ping: async () => 'LOADING',
    });

    const result = await probe.check(500);
    expect(result.status).toBe('down');
    expect(result.error).toContain('Unexpected Redis PING response');
  });

  it('times out unresponsive Redis instances cleanly', async () => {
    const probe = createRedisHealthProbe({
      status: 'ready',
      connect: async () => undefined,
      ping: () => new Promise(() => undefined),
    });

    const result = await probe.check(40);
    expect(result.status).toBe('down');
    expect(result.error).toContain('timed out');
  });
});
