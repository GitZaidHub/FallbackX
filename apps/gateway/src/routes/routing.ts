import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {RoutingPolicyService} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {AuthGuards} from '../plugins/auth';

const projectParamsSchema = z.object({
  projectId: z.string().uuid('projectId must be a valid UUID'),
});

const routingTargetSchema = z.object({
  provider: z.enum(['groq', 'gemini', 'openai', 'anthropic']),
  model: z.string().min(1).max(120),
  priority: z.number().int().min(1).max(100),
  timeoutMs: z.number().int().min(500).max(120_000).optional(),
  enabled: z.boolean().default(true),
});

const upsertRoutingPolicySchema = z.object({
  name: z.string().min(1).max(120).default('default'),
  enabled: z.boolean().default(true),
  targets: z.array(routingTargetSchema).min(1).max(10),
  maxFallbackAttempts: z.number().int().min(0).max(5).default(3),
  requireCapabilities: z
    .object({
      streaming: z.boolean().optional(),
      jsonMode: z.boolean().optional(),
      systemPrompt: z.boolean().optional(),
    })
    .default({systemPrompt: true}),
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

export async function registerRoutingRoutes(
  app: FastifyInstance,
  routingPolicyService: RoutingPolicyService,
  guards: AuthGuards,
): Promise<void> {
  app.get(
    '/v1/projects/:projectId/routing-policy',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectParamsSchema, request.params);
      const policy = await routingPolicyService.getPolicyForUser(userId, projectId);
      return reply.code(200).send({policy});
    },
  );

  app.put(
    '/v1/projects/:projectId/routing-policy',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectParamsSchema, request.params);
      const body = parseOrThrow(upsertRoutingPolicySchema, request.body);

      const policy = await routingPolicyService.upsertPolicyForUser(
        userId,
        projectId,
        body,
        {
          requestId: request.id,
          ipAddress: request.ip,
        },
      );

      return reply.code(200).send({policy});
    },
  );
}
