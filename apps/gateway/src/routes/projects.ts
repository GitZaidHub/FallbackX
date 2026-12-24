import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {ProjectService} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {AuthGuards} from '../plugins/auth';

const projectIdParamsSchema = z.object({
  projectId: z.string().uuid('projectId must be a valid UUID'),
});

const createProjectBodySchema = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase alphanumeric with hyphens')
    .optional(),
  description: z.string().max(500).nullable().optional(),
});

const updateProjectBodySchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(500).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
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

export async function registerProjectRoutes(
  app: FastifyInstance,
  projectService: ProjectService,
  guards: AuthGuards,
): Promise<void> {
  app.post('/v1/projects', {preHandler: guards.requireUserAuth}, async (request, reply) => {
    const userId = request.authUser?.id;
    if (!userId) {
      throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
    }

    const body = parseOrThrow(createProjectBodySchema, request.body);
    const project = await projectService.createProject(userId, body, {
      requestId: request.id,
      ipAddress: request.ip,
    });

    return reply.code(201).send({project});
  });

  app.get('/v1/projects', {preHandler: guards.requireUserAuth}, async (request, reply) => {
    const userId = request.authUser?.id;
    if (!userId) {
      throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
    }

    const projects = await projectService.listProjects(userId);
    return reply.code(200).send({projects});
  });

  app.get(
    '/v1/projects/:projectId',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectIdParamsSchema, request.params);
      const project = await projectService.getProject(userId, projectId);
      return reply.code(200).send({project});
    },
  );

  app.patch(
    '/v1/projects/:projectId',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectIdParamsSchema, request.params);
      const body = parseOrThrow(updateProjectBodySchema, request.body);
      const project = await projectService.updateProject(userId, projectId, body, {
        requestId: request.id,
        ipAddress: request.ip,
      });

      return reply.code(200).send({project});
    },
  );

  app.delete(
    '/v1/projects/:projectId',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectIdParamsSchema, request.params);
      await projectService.deleteProject(userId, projectId, {
        requestId: request.id,
        ipAddress: request.ip,
      });

      return reply.code(204).send();
    },
  );

  app.get(
    '/v1/projects/:projectId/audit-logs',
    {preHandler: guards.requireUserAuth},
    async (request, reply) => {
      const userId = request.authUser?.id;
      if (!userId) {
        throw new GatewayError('Unauthorized', GatewayErrorCode.UNAUTHORIZED, 401, true);
      }

      const {projectId} = parseOrThrow(projectIdParamsSchema, request.params);
      const {limit} = parseOrThrow(auditQuerySchema, request.query);
      const auditLogs = await projectService.listAuditLogs(userId, projectId, limit);
      return reply.code(200).send({auditLogs});
    },
  );
}
