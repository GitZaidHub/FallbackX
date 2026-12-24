import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {AuthService} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {AuthGuards} from '../plugins/auth';

const registerBodySchema = z.object({
  email: z.string().email().max(255),
  name: z.string().min(1).max(120),
  password: z.string().min(10, 'Password must be at least 10 characters').max(128),
});

const loginBodySchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(128),
});

function parseOrThrow<T>(schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw new GatewayError(details, GatewayErrorCode.INVALID_REQUEST, 400, true);
  }
  return result.data;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  authService: AuthService,
  guards: AuthGuards,
): Promise<void> {
  app.post('/v1/auth/register', async (request, reply) => {
    const body = parseOrThrow(registerBodySchema, request.body);
    const result = await authService.register(body, {
      requestId: request.id,
      ipAddress: request.ip,
    });

    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');
    return reply.code(201).send(result);
  });

  app.post('/v1/auth/login', async (request, reply) => {
    const body = parseOrThrow(loginBodySchema, request.body);
    const result = await authService.login(body, {
      requestId: request.id,
      ipAddress: request.ip,
    });

    reply.header('cache-control', 'no-store');
    reply.header('pragma', 'no-cache');
    return reply.code(200).send(result);
  });

  app.get('/v1/auth/me', {preHandler: guards.requireUserAuth}, async (request, reply) => {
    const userId = request.authUser?.id;
    if (!userId) {
      throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
    }

    const user = await authService.getProfile(userId);
    return reply.code(200).send({user});
  });

  app.get(
    '/v1/auth/api-key/verify',
    {preHandler: guards.requireApiKeyAuth()},
    async (request, reply) => {
      return reply.code(200).send({
        valid: true,
        apiKey: request.apiKeyAuth,
      });
    },
  );
}
