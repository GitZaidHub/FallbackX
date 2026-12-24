import crypto from 'node:crypto';
import argon2 from 'argon2';
import jwt, {type JwtPayload, type SignOptions} from 'jsonwebtoken';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP minimum baseline)
  timeCost: 2,
  parallelism: 1,
} as const;

let dummyPasswordHashPromise: Promise<string> | undefined;

export async function hashPassword(plainPassword: string): Promise<string> {
  return argon2.hash(plainPassword, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plainPassword: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plainPassword);
  } catch {
    return false;
  }
}

export async function verifyDummyPassword(plainPassword: string): Promise<void> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword(crypto.randomBytes(32).toString('hex'));
  }
  const dummyHash = await dummyPasswordHashPromise;
  await verifyPassword(dummyHash, plainPassword);
}

export const API_KEY_FORMAT_PATTERN = /^fx_(live|test)_[a-f0-9]{8}_[A-Za-z0-9_-]{32,64}$/;

export interface GeneratedApiKey {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}

export function hashApiKey(rawKey: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(rawKey, 'utf8').digest('hex');
}

export function generateApiKey(
  pepper: string,
  environment: 'live' | 'test' = 'live',
): GeneratedApiKey {
  const shortId = crypto.randomBytes(4).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  const keyPrefix = `fx_${environment}_${shortId}`;
  const rawKey = `${keyPrefix}_${secret}`;
  const keyHash = hashApiKey(rawKey, pepper);

  return {rawKey, keyPrefix, keyHash};
}

export function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b)) {
    return false;
  }
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface JwtConfig {
  secret: string;
  expiresIn: string;
  issuer: string;
  audience: string;
}

export interface AccessTokenClaims {
  sub: string;
  email: string;
  name: string;
}

export function signAccessToken(claims: AccessTokenClaims, config: JwtConfig): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: config.expiresIn as SignOptions['expiresIn'],
    issuer: config.issuer,
    audience: config.audience,
  };

  return jwt.sign(
    {
      sub: claims.sub,
      email: claims.email,
      name: claims.name,
      typ: 'access',
    },
    config.secret,
    options,
  );
}

export function verifyAccessToken(token: string, config: JwtConfig): AccessTokenClaims {
  try {
    const decoded = jwt.verify(token, config.secret, {
      algorithms: ['HS256'],
      issuer: config.issuer,
      audience: config.audience,
    }) as JwtPayload;

    if (
      decoded.typ !== 'access' ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string'
    ) {
      throw new GatewayError(
        'Invalid authentication token',
        GatewayErrorCode.UNAUTHORIZED,
        401,
        true,
      );
    }

    return {
      sub: decoded.sub,
      email: decoded.email,
      name: decoded.name,
    };
  } catch (error) {
    if (error instanceof GatewayError) {
      throw error;
    }
    throw new GatewayError(
      'Invalid or expired authentication token',
      GatewayErrorCode.UNAUTHORIZED,
      401,
      true,
    );
  }
}
