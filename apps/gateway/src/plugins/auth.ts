import type {FastifyRequest} from 'fastify';
import type {
  ApiKeyScope,
  ApiKeyService,
  AuthenticatedApiKey,
  AuthenticatedUser,
  AuthService,
} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
    apiKeyAuth?: AuthenticatedApiKey;
  }
}

export function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  const raw = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;

  if (!raw) {
    return null;
  }

  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  return parts[1];
}

export function extractApiKey(request: FastifyRequest): string | null {
  const xApiKey = request.headers['x-api-key'];
  const headerKey = Array.isArray(xApiKey) ? xApiKey[0] : xApiKey;
  if (headerKey && headerKey.trim().length > 0) {
    return headerKey.trim();
  }

  const bearer = extractBearerToken(request.headers.authorization);
  if (bearer && bearer.startsWith('fx_')) {
    return bearer;
  }

  return null;
}

export interface AuthGuards {
  requireUserAuth(request: FastifyRequest): Promise<void>;
  requireApiKeyAuth(requiredScope?: ApiKeyScope): (request: FastifyRequest) => Promise<void>;
}

export function createAuthGuards(
  authService: AuthService,
  apiKeyService: ApiKeyService,
): AuthGuards {
  return {
    async requireUserAuth(request: FastifyRequest): Promise<void> {
      const token = extractBearerToken(request.headers.authorization);
      if (!token) {
        throw new GatewayError(
          'Missing bearer authentication token',
          GatewayErrorCode.UNAUTHORIZED,
          401,
          true,
        );
      }

      request.authUser = await authService.authenticateToken(token);
    },

    requireApiKeyAuth(requiredScope?: ApiKeyScope) {
      return async (request: FastifyRequest): Promise<void> => {
        const rawKey = extractApiKey(request);
        if (!rawKey) {
          throw new GatewayError(
            'Missing API key',
            GatewayErrorCode.API_KEY_INVALID,
            401,
            true,
          );
        }

        request.apiKeyAuth = await apiKeyService.authenticateApiKey(rawKey, requiredScope);
      };
    },
  };
}
