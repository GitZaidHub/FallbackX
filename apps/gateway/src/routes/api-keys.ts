import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {ApiKeyScope, type ApiKeyService} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {AuthGuards} from '../plugins/auth';

const projectParamsSchema = z.object({
  projectId: z.string().uuid('projectId must be a valid UUID'),
});

const keyParamsSchema = z.object({
  projectId: z.string().uuid('projectId must be a valid UUID'),
  keyId: z.string().uuid('keyId must be a valid UUID'),
});

const createApiKeyBodySchema = z.object({
  name: z.string().min(1).max(120),
  environment: z.enum(['live', 'test']).default('live'),
  scopes: z
    .array(z.enum([ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ, ApiKeyScope.USAGE_READ]))
    .min(1)
    .max(3)
    .optional(),
  expiresAt: z.string().datetime({offset: true}).nullable().optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, payload: unknown): T {
  const result = schema.safeParse(payload);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
      .join('; ');
    throw new GatewayError(details, GatewayErrorCode.INVALID_REQUEST, 400, true);
  }
  return result.data;
}

export async function registerApiKeyRoutes(
  app: FastifyInstance,
  apiKeyService: ApiKeyService,
  guards: AuthGuards,
): Promise<void> {
  app.post(
    '/v1/projects/:projectId/api-keys',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectParamsSchema, request.params);
      const body = parseOrThrow(createApiKeyBodySchema, request.body);

      const created = await apiKeyService.createApiKey(
        userId,
        projectId,
        {
          name: body.name,
          environment: body.environment,
          scopes: body.scopes,
          expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
        },
        {
          requestId: request.id,
          ipAddress: request.ip,
        },
      );

      // Single-reveal API key secret must never be cached by browsers or intermediaries.
      reply.header('cache-control', 'no-store');
      reply.header('pragma', 'no-cache');
      return reply.code(201).send(created);
    },
  );

  app.get(
    '/v1/projects/:projectId/api-keys',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectParamsSchema, request.params);
      const apiKeys = await apiKeyService.listApiKeys(userId, projectId);
      return reply.code(200).send({apiKeys});
    },
  );

  app.delete(
    '/v1/projects/:projectId/api-keys/:keyId',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId, keyId} = parseOrThrow(keyParamsSchema, request.params);
      const apiKey = await apiKeyService.revokeApiKey(userId, projectId, keyId, {
        requestId: request.id,
        ipAddress: request.ip,
      });

      return reply.code(200).send({apiKey});
    },
  );
}
