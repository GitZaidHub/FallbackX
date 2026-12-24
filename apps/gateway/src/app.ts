import crypto from 'node:crypto';
import cors from '@fastify/cors';
import Fastify, {type FastifyError, type FastifyInstance} from 'fastify';
import type {AppConfig} from '@fallbackx/config';
import type {
  ApiKeyService,
  AuthService,
  LLMOrchestrator,
  ProjectService,
  RoutingPolicyService,
} from '@fallbackx/core';
import type {ProviderRegistry} from '@fallbackx/providers';
import {
  GatewayError,
  GatewayErrorCode,
  buildLoggerOptions,
  type HealthProbe,
} from '@fallbackx/shared';
import {createAuthGuards} from './plugins/auth';
import {registerApiKeyRoutes} from './routes/api-keys';
import {registerAuthRoutes} from './routes/auth';
import {registerCompletionRoutes} from './routes/completions';
import {registerHealthRoutes} from './routes/health';
import {registerProjectRoutes} from './routes/projects';
import {registerRoutingRoutes} from './routes/routing';

export interface GatewayServices {
  authService: AuthService;
  projectService: ProjectService;
  apiKeyService: ApiKeyService;
  providerRegistry?: ProviderRegistry;
  routingPolicyService?: RoutingPolicyService;
  orchestrator?: LLMOrchestrator;
}

export interface GatewayDependencies {
  config: AppConfig;
  probes: HealthProbe[];
  services?: GatewayServices;
}

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(rawHeader: string | string[] | undefined): string {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (candidate && SAFE_REQUEST_ID_PATTERN.test(candidate)) {
    return candidate;
  }
  return crypto.randomUUID();
}

export async function buildGatewayApp(deps: GatewayDependencies): Promise<FastifyInstance> {
  const {config, probes, services} = deps;

  const app = Fastify({
    logger: buildLoggerOptions({
      level: config.logLevel,
      service: config.serviceName,
      environment: config.nodeEnv,
    }),
    bodyLimit: config.gateway.bodyLimitBytes,
    trustProxy: true,
    requestIdHeader: false,
    genReqId: (req) => resolveRequestId(req.headers['x-request-id']),
  });

  await app.register(cors, {
    origin: (origin, callback) => {
      // Allow non-browser / server-to-server requests without an Origin header.
      if (!origin) {
        callback(null, true);
        return;
      }

      if (
        config.gateway.corsAllowedOrigins.includes('*') ||
        config.gateway.corsAllowedOrigins.includes(origin)
      ) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Request-Id'],
    exposedHeaders: [
      'X-Request-Id',
      'X-FallbackX-Provider',
      'X-FallbackX-Model',
      'X-FallbackX-Latency-Ms',
      'X-FallbackX-Fallback-Used',
      'X-FallbackX-Attempts',
      'X-FallbackX-Policy-Version',
      'RateLimit-Limit',
      'RateLimit-Remaining',
      'RateLimit-Reset',
      'Retry-After',
    ],
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    return payload;
  });

  app.setNotFoundHandler(async (request, reply) => {
    return reply.code(404).send({
      error: {
        code: GatewayErrorCode.NOT_FOUND,
        message: 'Route not found',
        requestId: request.id,
      },
    });
  });

  app.setErrorHandler(async (error: FastifyError | GatewayError | Error, request, reply) => {
    if (error instanceof GatewayError) {
      request.log.warn({err: error, code: error.code}, 'Handled gateway error');
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.expose ? error.message : 'Request failed',
          requestId: request.id,
        },
      });
    }

    const statusCode =
      'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;

    if (statusCode >= 400 && statusCode < 500) {
      request.log.warn({err: error}, 'Client request error');
      return reply.code(statusCode).send({
        error: {
          code: GatewayErrorCode.INVALID_REQUEST,
          message: error.message || 'Invalid request',
          requestId: request.id,
        },
      });
    }

    request.log.error({err: error}, 'Unhandled internal error');
    return reply.code(500).send({
      error: {
        code: GatewayErrorCode.INTERNAL_ERROR,
        message: 'Internal server error',
        requestId: request.id,
      },
    });
  });

  await registerHealthRoutes(app, {
    serviceName: config.serviceName,
    serviceVersion: config.serviceVersion,
    healthcheckTimeoutMs: config.gateway.healthcheckTimeoutMs,
    probes,
  });

  if (services) {
    const guards = createAuthGuards(services.authService, services.apiKeyService);
    await registerAuthRoutes(app, services.authService, guards);
    await registerProjectRoutes(app, services.projectService, guards);
    await registerApiKeyRoutes(app, services.apiKeyService, guards);

    if (services.routingPolicyService) {
      await registerRoutingRoutes(app, services.routingPolicyService, guards);
    }

    if (services.providerRegistry) {
      await registerCompletionRoutes(app, services.providerRegistry, guards, {
        maxTimeoutMs: Math.max(
          config.providers.groq.timeoutMs,
          config.providers.gemini.timeoutMs,
        ),
        orchestrator: services.orchestrator,
      });
    }
  }

  return app;
}
