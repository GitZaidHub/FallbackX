import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {
  AllProvidersFailedError,
  ApiKeyScope,
  type LLMOrchestrator,
} from '@fallbackx/core';
import {
  ProviderError,
  ProviderErrorCategory,
  type ProviderRegistry,
} from '@fallbackx/providers';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {AuthGuards} from '../plugins/auth';

const chatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string().min(1).max(100_000),
  name: z.string().min(1).max(64).optional(),
});

const chatCompletionBodySchema = z.object({
  model: z.string().min(1).max(120),
  messages: z.array(chatMessageSchema).min(1).max(200),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().min(1).max(32_768).optional(),
  top_p: z.number().min(0).max(1).optional(),
  stop: z
    .union([z.string().min(1).max(256), z.array(z.string().min(1).max(256)).min(1).max(4)])
    .optional(),
  stream: z.boolean().optional(),
  timeout_ms: z.number().int().min(500).max(120_000).optional(),
  user: z.string().max(128).optional(),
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

export interface CompletionRoutesOptions {
  maxTimeoutMs: number;
  orchestrator?: LLMOrchestrator;
}

export async function registerCompletionRoutes(
  app: FastifyInstance,
  registry: ProviderRegistry,
  guards: AuthGuards,
  options: CompletionRoutesOptions,
): Promise<void> {
  app.get(
    '/v1/models',
    {preHandler: guards.requireApiKeyAuth(ApiKeyScope.MODELS_READ)},
    async (_request, reply) => {
      const models = registry.listModels().map((model) => ({
        id: model.id,
        object: model.object,
        created: model.created,
        owned_by: model.ownedBy,
        provider: model.provider,
        max_context_tokens: model.maxContextTokens,
        capabilities: model.capabilities,
      }));

      return reply.code(200).send({
        object: 'list',
        data: models,
      });
    },
  );

  app.post(
    '/v1/chat/completions',
    {preHandler: guards.requireApiKeyAuth(ApiKeyScope.LLM_INVOKE)},
    async (request, reply) => {
      const body = parseOrThrow(chatCompletionBodySchema, request.body);

      if (body.stream) {
        throw new GatewayError(
          'Streaming completions (stream=true) are not enabled yet',
          GatewayErrorCode.INVALID_REQUEST,
          400,
          true,
        );
      }

      const timeoutMs =
        body.timeout_ms !== undefined
          ? Math.min(body.timeout_ms, options.maxTimeoutMs)
          : options.maxTimeoutMs;

      const normalizedRequest = {
        model: body.model,
        messages: body.messages,
        ...(body.temperature !== undefined ? {temperature: body.temperature} : {}),
        ...(body.max_tokens !== undefined ? {maxTokens: body.max_tokens} : {}),
        ...(body.top_p !== undefined ? {topP: body.top_p} : {}),
        ...(body.stop !== undefined ? {stop: body.stop} : {}),
        ...(body.user !== undefined ? {user: body.user} : {}),
      };

      try {
        if (options.orchestrator && request.apiKeyAuth) {
          const orchestrated = await options.orchestrator.executeChatCompletion(
            normalizedRequest,
            {
              projectId: request.apiKeyAuth.projectId,
              timeoutMs,
              requestId: request.id,
            },
          );

          const result = orchestrated.response;
          reply.header('x-fallbackx-provider', result.provider);
          reply.header('x-fallbackx-model', result.model);
          reply.header('x-fallbackx-latency-ms', String(result.latencyMs));
          reply.header('x-fallbackx-fallback-used', String(orchestrated.fallbackUsed));
          reply.header('x-fallbackx-attempts', String(orchestrated.attempts.length));
          reply.header('x-fallbackx-policy-version', String(orchestrated.routingPolicyVersion));

          return reply.code(200).send({
            id: result.id,
            object: result.object,
            created: result.created,
            model: result.model,
            provider: result.provider,
            choices: result.choices.map((choice) => ({
              index: choice.index,
              message: choice.message,
              finish_reason: choice.finishReason,
            })),
            usage: {
              prompt_tokens: result.usage.promptTokens,
              completion_tokens: result.usage.completionTokens,
              total_tokens: result.usage.totalTokens,
            },
          });
        }

        const provider = registry.resolveForModel(body.model);
        const result = await provider.chatCompletion(normalizedRequest, {
          timeoutMs,
          requestId: request.id,
        });

        reply.header('x-fallbackx-provider', result.provider);
        reply.header('x-fallbackx-model', result.model);
        reply.header('x-fallbackx-latency-ms', String(result.latencyMs));
        reply.header('x-fallbackx-fallback-used', 'false');

        return reply.code(200).send({
          id: result.id,
          object: result.object,
          created: result.created,
          model: result.model,
          provider: result.provider,
          choices: result.choices.map((choice) => ({
            index: choice.index,
            message: choice.message,
            finish_reason: choice.finishReason,
          })),
          usage: {
            prompt_tokens: result.usage.promptTokens,
            completion_tokens: result.usage.completionTokens,
            total_tokens: result.usage.totalTokens,
          },
        });
      } catch (error) {
        if (error instanceof AllProvidersFailedError) {
          request.log.error(
            {attempts: error.attempts.length, statusCode: error.statusCode},
            'All providers failed during orchestrated completion',
          );

          reply.header('x-fallbackx-fallback-used', 'true');
          reply.header('x-fallbackx-attempts', String(error.attempts.length));
          if (error.retryAfterMs !== undefined) {
            reply.header('retry-after', String(Math.ceil(error.retryAfterMs / 1000)));
          }

          return reply.code(error.statusCode).send({
            error: {
              code: error.code,
              message: error.message,
              retryable: true,
              attempts: error.attempts.map((attempt) => ({
                provider: attempt.provider,
                model: attempt.model,
                outcome: attempt.outcome,
                ...(attempt.errorCategory ? {category: attempt.errorCategory} : {}),
                ...(attempt.upstreamStatus ? {upstream_status: attempt.upstreamStatus} : {}),
                ...(attempt.reason ? {reason: attempt.reason} : {}),
                latency_ms: attempt.latencyMs,
              })),
              requestId: request.id,
            },
          });
        }

        if (error instanceof ProviderError) {
          request.log.warn(
            {
              provider: error.provider,
              category: error.category,
              upstreamStatus: error.upstreamStatus,
              retryable: error.retryable,
            },
            'Provider completion request failed',
          );

          if (error.retryAfterMs !== undefined) {
            reply.header('retry-after', String(Math.ceil(error.retryAfterMs / 1000)));
          }

          const code =
            error.category === ProviderErrorCategory.RATE_LIMIT
              ? GatewayErrorCode.RATE_LIMITED
              : error.category === ProviderErrorCategory.MODEL_NOT_FOUND
                ? GatewayErrorCode.MODEL_NOT_FOUND
                : error.category === ProviderErrorCategory.INVALID_REQUEST
                  ? GatewayErrorCode.INVALID_REQUEST
                  : GatewayErrorCode.PROVIDER_ERROR;

          return reply.code(error.statusCode).send({
            error: {
              code,
              message: error.message,
              provider: error.provider,
              retryable: error.retryable,
              requestId: request.id,
            },
          });
        }
        throw error;
      }
    },
  );
}
