import {afterEach, describe, expect, it} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {loadConfig} from '@fallbackx/config';
import {
  ApiKeyScope,
  ApiKeyService,
  AuthService,
  LLMOrchestrator,
  ProjectRole,
  ProjectService,
  RoutingPolicyService,
  type RoutingPolicyRecord,
  type RoutingPolicyRepository,
  type UpsertRoutingPolicyInput,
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
import crypto from 'node:crypto';

class InMemoryRoutingRepo implements RoutingPolicyRepository {
  private readonly store = new Map<string, RoutingPolicyRecord>();

  async findByProjectId(projectId: string): Promise<RoutingPolicyRecord | null> {
    return this.store.get(projectId) ?? null;
  }

  async upsertForProject(
    projectId: string,
    input: UpsertRoutingPolicyInput,
  ): Promise<RoutingPolicyRecord> {
    const existing = this.store.get(projectId);
    const now = new Date();
    const record: RoutingPolicyRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      projectId,
      version: (existing?.version ?? 0) + 1,
      name: input.name,
      enabled: input.enabled,
      targets: input.targets.map((target) => ({...target})),
      maxFallbackAttempts: input.maxFallbackAttempts,
      requireCapabilities: {...input.requireCapabilities},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.set(projectId, record);
    return record;
  }
}

async function createRoutingHarness(options: {
  groqStatus: number;
  geminiStatus?: number;
}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgresql://fallbackx:test_pw@localhost:5432/fallbackx_db',
    REDIS_URL: 'redis://:test_pw@localhost:6379',
    JWT_SECRET: 'routing-integration-jwt-secret-32-chars!',
    API_KEY_PEPPER: 'routing-integration-pepper-32-chars-min!',
  });

  const userRepo = new InMemoryUserRepository();
  const projectRepo = new InMemoryProjectRepository();
  const apiKeyRepo = new InMemoryApiKeyRepository();
  const auditRepo = new InMemoryAuditLogRepository();
  const routingRepo = new InMemoryRoutingRepo();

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
        options.groqStatus === 200
          ? new Response(
              JSON.stringify({
                id: 'groq_200',
                created: 1735000000,
                model: 'llama-3.3-70b-versatile',
                choices: [
                  {index: 0, message: {role: 'assistant', content: 'Groq OK'}, finish_reason: 'stop'},
                ],
                usage: {prompt_tokens: 5, completion_tokens: 2, total_tokens: 7},
              }),
              {status: 200, headers: {'content-type': 'application/json'}},
            )
          : new Response(JSON.stringify({error: {message: `Groq HTTP ${options.groqStatus}`}}), {
              status: options.groqStatus,
            }),
    }),
  );

  const geminiStatus = options.geminiStatus ?? 200;
  const mockGemini: GeminiInteractionsClient = {
    interactions: {
      create: (async () => {
        if (geminiStatus !== 200) {
          const err = new Error(`Gemini HTTP ${geminiStatus}`) as Error & {status: number};
          err.status = geminiStatus;
          throw err;
        }
        return {
          id: 'gemini_200',
          model: 'gemini-helium',
          status: 'completed',
          output_text: 'Gemini Fallback OK',
          usage: {total_input_tokens: 5, total_output_tokens: 3, total_tokens: 8},
        };
      }) as unknown as GeminiInteractionsClient['interactions']['create'],
    },
  };
  providerRegistry.register(
    new GeminiProvider({apiKey: 'gem_mock', clientFactory: () => mockGemini}),
  );

  const routingPolicyService = new RoutingPolicyService({
    routingPolicyRepository: routingRepo,
    projectService,
    auditLogRepository: auditRepo,
    providerRegistry,
  });

  const orchestrator = new LLMOrchestrator({
    providerRegistry,
    routingPolicyService,
  });

  const app = await buildGatewayApp({
    config,
    probes: [],
    services: {
      authService,
      projectService,
      apiKeyService,
      providerRegistry,
      routingPolicyService,
      orchestrator,
    },
  });

  const owner = await authService.register({
    email: 'owner@routing.test',
    name: 'Owner',
    password: 'StrongPassword123!',
  });
  const viewer = await authService.register({
    email: 'viewer@routing.test',
    name: 'Viewer',
    password: 'StrongPassword123!',
  });
  const project = await projectService.createProject(owner.user.id, {name: 'Failover Project'});
  projectRepo.addMember(project.id, viewer.user.id, ProjectRole.VIEWER);

  const apiKey = await apiKeyService.createApiKey(owner.user.id, project.id, {
    name: 'Runtime Key',
    scopes: [ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ],
  });

  return {
    app,
    projectId: project.id,
    ownerToken: owner.accessToken,
    viewerToken: viewer.accessToken,
    apiKey: apiKey.secretKey,
    auditRepo,
  };
}

describe('Phase 5: Routing policy API and automatic provider failover', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined;
    }
  });

  it('serves default policy, enforces RBAC on updates, validates targets, and versions changes', async () => {
    const harness = await createRoutingHarness({groqStatus: 200});
    app = harness.app;

    const getDefault = await app.inject({
      method: 'GET',
      url: `/v1/projects/${harness.projectId}/routing-policy`,
      headers: {authorization: `Bearer ${harness.viewerToken}`},
    });
    expect(getDefault.statusCode).toBe(200);
    expect(getDefault.json().policy.isDefault).toBe(true);
    expect(getDefault.json().policy.version).toBe(0);

    // Viewer cannot modify policy.
    const viewerPut = await app.inject({
      method: 'PUT',
      url: `/v1/projects/${harness.projectId}/routing-policy`,
      headers: {authorization: `Bearer ${harness.viewerToken}`},
      payload: {
        targets: [{provider: 'gemini', model: 'gemini-helium', priority: 1, enabled: true}],
      },
    });
    expect(viewerPut.statusCode).toBe(403);

    // Invalid model rejected.
    const invalidPut = await app.inject({
      method: 'PUT',
      url: `/v1/projects/${harness.projectId}/routing-policy`,
      headers: {authorization: `Bearer ${harness.ownerToken}`},
      payload: {
        targets: [{provider: 'groq', model: 'nonexistent', priority: 1, enabled: true}],
      },
    });
    expect(invalidPut.statusCode).toBe(400);

    // Valid policy update increments version to 1 and records audit log.
    const validPut = await app.inject({
      method: 'PUT',
      url: `/v1/projects/${harness.projectId}/routing-policy`,
      headers: {authorization: `Bearer ${harness.ownerToken}`},
      payload: {
        name: 'Gemini First',
        enabled: true,
        maxFallbackAttempts: 2,
        targets: [
          {provider: 'gemini', model: 'gemini-helium', priority: 1, enabled: true},
          {provider: 'groq', model: 'llama-3.3-70b-versatile', priority: 2, enabled: true},
        ],
      },
    });
    expect(validPut.statusCode).toBe(200);
    expect(validPut.json().policy.version).toBe(1);
    expect(validPut.json().policy.isDefault).toBe(false);

    const actions = harness.auditRepo.entries.map((entry) => entry.action);
    expect(actions).toContain('routing_policy.updated');
  });

  it('automatically fails over from Groq 503 to Gemini with routing headers', async () => {
    const harness = await createRoutingHarness({groqStatus: 503, geminiStatus: 200});
    app = harness.app;

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Hello failover'}],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-fallbackx-provider']).toBe('gemini');
    expect(res.headers['x-fallbackx-model']).toBe('gemini-helium');
    expect(res.headers['x-fallbackx-fallback-used']).toBe('true');
    expect(res.headers['x-fallbackx-attempts']).toBe('2');
    expect(res.json().choices[0].message.content).toBe('Gemini Fallback OK');
  });

  it('returns 503 with attempt trace when all providers fail', async () => {
    const harness = await createRoutingHarness({groqStatus: 503, geminiStatus: 503});
    app = harness.app;

    const res = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: {'x-api-key': harness.apiKey},
      payload: {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'All down test'}],
      },
    });

    expect(res.statusCode).toBe(503);
    expect(res.headers['x-fallbackx-fallback-used']).toBe('true');
    expect(res.headers['x-fallbackx-attempts']).toBe('2');
    expect(res.json().error.attempts).toHaveLength(2);
  });
});
