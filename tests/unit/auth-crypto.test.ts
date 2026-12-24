import {describe, expect, it} from 'vitest';
import {loadConfig} from '@fallbackx/config';
import {
  API_KEY_FORMAT_PATTERN,
  generateApiKey,
  hashApiKey,
  hashPassword,
  safeHexEqual,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from '@fallbackx/core';

const TEST_PEPPER = 'test-pepper-at-least-32-characters-long-001';
const TEST_JWT_CONFIG = {
  secret: 'test-jwt-secret-at-least-32-characters-long',
  expiresIn: '1h',
  issuer: 'fallbackx-gateway',
  audience: 'fallbackx-dashboard',
};

describe('Argon2id password hashing', () => {
  it('hashes and verifies matching passwords and rejects wrong ones', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!');

    expect(hash).toContain('$argon2id$');
    expect(hash).not.toContain('CorrectHorseBatteryStaple!');
    expect(await verifyPassword(hash, 'CorrectHorseBatteryStaple!')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword123!')).toBe(false);
  });
});

describe('API key generation and HMAC hashing', () => {
  it('generates prefixed random keys and hashes deterministically with pepper', () => {
    const first = generateApiKey(TEST_PEPPER, 'live');
    const second = generateApiKey(TEST_PEPPER, 'live');

    expect(first.rawKey).toMatch(API_KEY_FORMAT_PATTERN);
    expect(first.rawKey.startsWith(`${first.keyPrefix}_`)).toBe(true);
    expect(first.keyHash).toHaveLength(64);
    expect(first.rawKey).not.toBe(second.rawKey);
    expect(first.keyHash).toBe(hashApiKey(first.rawKey, TEST_PEPPER));
    expect(first.keyHash).not.toBe(hashApiKey(first.rawKey, `${TEST_PEPPER}-other`));
  });

  it('compares hex hashes with safeHexEqual', () => {
    const hash = hashApiKey('fx_live_00000000_abcdefghijklmnopqrstuvwxyz012345', TEST_PEPPER);
    expect(safeHexEqual(hash, hash)).toBe(true);
    expect(safeHexEqual(hash, `${hash.slice(0, -1)}0`)).toBe(false);
    expect(safeHexEqual('short', hash)).toBe(false);
  });
});

describe('HS256 JWT tokens', () => {
  it('signs and verifies valid access tokens', () => {
    const token = signAccessToken(
      {sub: 'user-1', email: 'dev@fallbackx.io', name: 'Dev'},
      TEST_JWT_CONFIG,
    );
    const claims = verifyAccessToken(token, TEST_JWT_CONFIG);

    expect(claims).toEqual({
      sub: 'user-1',
      email: 'dev@fallbackx.io',
      name: 'Dev',
    });
  });

  it('rejects tampered tokens and wrong secrets', () => {
    const token = signAccessToken(
      {sub: 'user-1', email: 'dev@fallbackx.io', name: 'Dev'},
      TEST_JWT_CONFIG,
    );
    const tampered = `${token.slice(0, -2)}xx`;

    expect(() => verifyAccessToken(tampered, TEST_JWT_CONFIG)).toThrowError(/Invalid/);
    expect(() =>
      verifyAccessToken(token, {...TEST_JWT_CONFIG, secret: 'different-secret-at-least-32-characters'}),
    ).toThrowError(/Invalid/);
  });

  it('rejects unsigned alg:none JWTs', () => {
    const header = Buffer.from(JSON.stringify({alg: 'none', typ: 'JWT'})).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({sub: 'admin', email: 'a@b.com', name: 'A', typ: 'access'}),
    ).toString('base64url');

    expect(() => verifyAccessToken(`${header}.${payload}.`, TEST_JWT_CONFIG)).toThrowError(
      /Invalid/,
    );
  });
});

describe('production auth secret enforcement', () => {
  it('requires JWT_SECRET and API_KEY_PEPPER in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://fallbackx:pw@localhost:5432/fallbackx_db',
        REDIS_URL: 'redis://:pw@localhost:6379',
        CORS_ALLOWED_ORIGINS: 'https://dashboard.example.com',
      }),
    ).toThrowError(/JWT_SECRET.*API_KEY_PEPPER/);
  });

  it('rejects short secrets without echoing raw values', () => {
    try {
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://fallbackx:pw@localhost:5432/fallbackx_db',
        REDIS_URL: 'redis://:pw@localhost:6379',
        CORS_ALLOWED_ORIGINS: 'https://dashboard.example.com',
        JWT_SECRET: 'too_short_secret_value',
        API_KEY_PEPPER: 'also_short',
      });
      throw new Error('Expected loadConfig to throw');
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      expect(message).toContain('JWT_SECRET');
      expect(message).not.toContain('too_short_secret_value');
      expect(message).not.toContain('also_short');
    }
  });
});
