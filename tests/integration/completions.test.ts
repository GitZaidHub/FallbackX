import {afterEach, describe, expect, it} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {loadConfig} from '@fallbackx/config';
import {
  ApiKeyScope,
  ApiKeyService,
  AuthService,
  ProjectService,
} from '@fallbackx/core';
import {GroqProvider, ProviderRegistry} from '@fallbackx/providers';
import {buildGatewayApp} from '../../apps/gateway/src/app';
import {
  InMemoryApiKeyRepository,
  InMemoryAuditLogRepository,
  InMemoryProjectRepository,
  InMemoryUserRepository,
} from '../helpers/in-memory-repositories';

async function createTestHarness(fetchFn: typeof fetch) {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://fallbackx:test_pw@localhost:5432/fallbackx_db',
    REDIS_URL: 'redis://:test_pw@localhost:6379',
    JWT_SECRET: 'completions-test-jwt-secret-32-chars-min',
    API_KEY_PEPPER: 'completions-test-pepper-32-chars-minimum',
  });

  const userRepo = new InMemoryUserRepository();
  const projectRepo = new InMemoryProjectRepository();
  const apiKeyRepo = new InMemoryApiKeyRepository();
  const auditRepo = new InMemoryAuditLogRepository();

  const authService = new AuthService({
    userRepository: userRepo,
    auditLogRepository: auditRepo,
    jwt: {
      secret: config.auth.jwtSecret,
      expiresIn: config.auth.jwtExpiresIn,
      issuer: config.auth.jwtIssuer,
      audience: config.auth.jwtAudience,
    },
  });
  const projectService = new ProjectService({
    projectRepository: projectRepo,
    auditLogRepository: auditRepo,
  });
  const apiKeyService = new ApiKeyService({
    apiKeyRepository: apiKeyRepo,
    projectRepository: projectRepo,
    auditLogRepository: auditRepo,
    projectService,
    apiKeyPepper: config.auth.apiKeyPepper,
  });

  const providerRegistry = new ProviderRegistry();
  providerRegistry.register(
    new GroqProvider({
      apiKey: 'gsk_test_only',
      fetchFn,
    }),
  );

  const app = await buildGatewayApp({
    config,
    probes: [],
    services: {authService, projectService, apiKeyService, providerRegistry},
  });

  const {user} = await authService.register({
    email: 'dev@completions.test',
    name: 'Dev',
    password: 'StrongPassword123!',
  });
  const project = await projectService.createProject(user.id, {name: 'Gateway App'});
  const fullKey = await apiKeyService.createApiKey(user.id, project.id, {
    name: 'Full Key',
    scopes: [ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ],
  });
  const modelsOnlyKey = await apiKeyService.createApiKey(user.id, project.id, {
    name: 'Models Only',
    scopes: [ApiKeyScope.MODELS_READ],
  });

  return {
    app,
    apiKey: fullKey.secretKey,
    modelsOnlyKey: modelsOnlyKey.secretKey,
  };
}

describe('Phase 3: /v1/models and /v1/chat/completions (Groq)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('lists Groq models on GET /v1/models and enforces API key auth', async () => {
    const harness = await createTestHarness(async () => new Response('{}', {status: 200}));
    app = harness.app;

    const unauth = await app.inject({method: 'GET', url: '/v1/models'});
    expect(unauth.statusCode).toBe(401);

    const res = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: {authorization: `Bearer ${harness.modelsOnlyKey}`},
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.object).toBe('list');
    expect(body.data.some((m: {id: string}) => m.id === 'llama-3.3-70b-versatile')).toBe(true);
  });

  it('completes valid OpenAI-compatible requests and enforces scopes and validation', async () => {
    const harness = await createTestHarness(async () =>
      new Response(
        JSON.stringify({
          id: 'chatcmpl_groq_ok',
          created: 1735000010,
          model: 'llama-3.3-70b-versatile',
          choices: [
            {
              index: 0,
              message: {role: 'assistant', content: 'Pong!'},
              finish_reason: 'stop',
            },
          ],
          usage: {prompt_tokens: 6, completion_tokens: 2, total_tokens: 8},
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      ),
    );
    app = harness.app;

    const forbidden = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.modelsOnlyKey},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Ping'}],
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const streamAttempt = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Ping'}],
        stream: true,
      },
    });
    expect(streamAttempt.statusCode).toBe(400);

    const unknownModel = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'nonexistent-model',
        messages: [{role: 'user', content: 'Ping'}],
      },
    });
    expect(unknownModel.statusCode).toBe(404);
    expect(unknownModel.json().error.code).toBe('MODEL_NOT_FOUND');

    const ok = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {authorization: `Bearer ${harness.apiKey}`},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Ping'}],
        temperature: 0.2,
        max_tokens: 64,
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['x-fallbackx-provider']).toBe('groq');
    expect(ok.headers['x-fallbackx-latency-ms']).toBeDefined();

    const body = ok.json();
    expect(body.object).toBe('chat.completion');
    expect(body.choices[0].message.content).toBe('Pong!');
    expect(body.choices[0].finish_reason).toBe('stop');
    expect(body.usage.total_tokens).toBe(8);
  });

  it('forwards Retry-After on upstream 429 and returns retryable metadata', async () => {
    const harness = await createTestHarness(async () =>
      new Response(JSON.stringify({error: {message: 'Too many requests'}}), {
        status: 429,
        headers: {'retry-after': '7'},
      }),
    );
    app = harness.app;

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'llama-3.1-8b-instant',
        messages: [{role: 'user', content: 'Hi'}],
      },
    });

    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('7');
    expect(res.json().error.code).toBe('RATE_LIMITED');
    expect(res.json().error.retryable).toBe(true);
    expect(res.json().error.provider).toBe('groq');
  });
});
