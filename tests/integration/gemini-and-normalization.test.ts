import {afterEach, describe, expect, it} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {loadConfig} from '@fallbackx/config';
import {
  ApiKeyScope,
  ApiKeyService,
  AuthService,
  ProjectService,
} from '@fallbackx/core';
import {
  GeminiProvider,
  GroqProvider,
  ProviderRegistry,
  type GeminiInteractionsClient,
} from '@fallbackx/providers';
import {buildGatewayApp} from '../../apps/gateway/src/app';
import {
  InMemoryApiKeyRepository,
  InMemoryAuditLogRepository,
  InMemoryProjectRepository,
  InMemoryUserRepository,
} from '../helpers/in-memory-repositories';

async function buildCrossProviderHarness() {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://fallbackx:test_pw@localhost:5432/fallbackx_db',
    REDIS_URL: 'redis://:test_pw@localhost:6379',
    JWT_SECRET: 'cross-provider-jwt-secret-32-chars-min!!',
    API_KEY_PEPPER: 'cross-provider-pepper-32-chars-minimum!!',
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
      apiKey: 'gsk_mock',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl_groq_norm',
            created: 1735000000,
            model: 'llama-3.3-70b-versatile',
            choices: [
              {index: 0, message: {role: 'assistant', content: 'Groq reply'}, finish_reason: 'stop'},
            ],
            usage: {prompt_tokens: 10, completion_tokens: 4, total_tokens: 14},
          }),
          {status: 200, headers: {'content-type': 'application/json'}},
        ),
    }),
  );

  const mockGeminiClient: GeminiInteractionsClient = {
    interactions: {
      create: (async () => ({
        id: 'int_gemini_norm',
        model: 'gemini-helium',
        status: 'completed',
        output_text: 'Gemini reply',
        usage: {total_input_tokens: 10, total_output_tokens: 4, total_tokens: 14},
      })) as unknown as GeminiInteractionsClient['interactions']['create'],
    },
  };

  providerRegistry.register(
    new GeminiProvider({
      apiKey: 'gemini_mock',
      clientFactory: () => mockGeminiClient,
    }),
  );

  const app = await buildGatewayApp({
    config,
    probes: [],
    services: {authService, projectService, apiKeyService, providerRegistry},
  });

  const {user} = await authService.register({
    email: 'multi@fallbackx.test',
    name: 'Multi',
    password: 'StrongPassword123!',
  });
  const project = await projectService.createProject(user.id, {name: 'Multi Provider'});
  const key = await apiKeyService.createApiKey(user.id, project.id, {
    name: 'All Models',
    scopes: [ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ],
  });

  return {app, apiKey: key.secretKey};
}

describe('Phase 4: Cross-provider normalization (Groq + Gemini)', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('lists both Groq and Gemini models and returns identical response shapes', async () => {
    const harness = await buildCrossProviderHarness();
    app = harness.app;

    const modelsRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: {'x-api-key': harness.apiKey},
    });
    expect(modelsRes.statusCode).toBe(200);
    const modelIds = modelsRes.json().data.map((m: {id: string}) => m.id);
    expect(modelIds).toContain('llama-3.3-70b-versatile');
    expect(modelIds).toContain('gemini-helium');
    expect(modelIds).toContain('gemini-3.5-flash-lite');

    const groqRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Hello'}],
      },
    });
    const geminiRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'gemini-helium',
        messages: [{role: 'user', content: 'Hello'}],
      },
    });

    expect(groqRes.statusCode).toBe(200);
    expect(geminiRes.statusCode).toBe(200);
    expect(groqRes.headers['x-fallbackx-provider']).toBe('groq');
    expect(geminiRes.headers['x-fallbackx-provider']).toBe('gemini');

    const groqBody = groqRes.json();
    const geminiBody = geminiRes.json();

    expect(Object.keys(geminiBody).sort()).toEqual(Object.keys(groqBody).sort());
    expect(geminiBody.object).toBe('chat.completion');
    expect(geminiBody.choices[0].message.role).toBe('assistant');
    expect(geminiBody.choices[0].message.content).toBe('Gemini reply');
    expect(geminiBody.choices[0].finish_reason).toBe('stop');
    expect(geminiBody.usage).toEqual(groqBody.usage);
  });
});
