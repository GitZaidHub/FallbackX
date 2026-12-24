import {describe, expect, it} from 'vitest';
import {
  AllProvidersFailedError,
  LLMOrchestrator,
  RoutingPolicyService,
  checkModelCompatibility,
  shouldFailoverOnError,
  type RoutingPolicyRecord,
  type RoutingPolicyRepository,
  type UpsertRoutingPolicyInput,
} from '@fallbackx/core';
import {
  GeminiProvider,
  GroqProvider,
  ProviderError,
  ProviderErrorCategory,
  ProviderRegistry,
  type ChatCompletionResponse,
  type GeminiInteractionsClient,
  type ModelDescriptor,
} from '@fallbackx/providers';
import {
  InMemoryAuditLogRepository,
  InMemoryProjectRepository,
} from '../helpers/in-memory-repositories';
import {ProjectService} from '@fallbackx/core';

class TestRoutingPolicyRepo implements RoutingPolicyRepository {
  private readonly byProject = new Map<string, RoutingPolicyRecord>();

  async findByProjectId(projectId: string): Promise<RoutingPolicyRecord | null> {
    return this.byProject.get(projectId) ?? null;
  }

  async upsertForProject(
    projectId: string,
    input: UpsertRoutingPolicyInput,
  ): Promise<RoutingPolicyRecord> {
    const existing = this.byProject.get(projectId);
    const now = new Date();
    const record: RoutingPolicyRecord = {
      id: existing?.id ?? 'policy-1',
      projectId,
      version: (existing?.version ?? 0) + 1,
      name: input.name,
      enabled: input.enabled,
      targets: input.targets.map((t) => ({...t})),
      maxFallbackAttempts: input.maxFallbackAttempts,
      requireCapabilities: {...input.requireCapabilities},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.byProject.set(projectId, record);
    return record;
  }
}

function makeGroqResult(content: string): ChatCompletionResponse {
  return {
    id: 'groq_ok',
    object: 'chat.completion',
    created: 1735000000,
    model: 'llama-3.3-70b-versatile',
    provider: 'groq',
    choices: [{index: 0, message: {role: 'assistant', content}, finishReason: 'stop'}],
    usage: {promptTokens: 5, completionTokens: 2, totalTokens: 7},
    latencyMs: 12,
  };
}

function createHarness(options: {
  groqHandler: () => Promise<Response>;
  geminiHandler: () => Promise<unknown>;
  groqModels?: readonly ModelDescriptor[];
}) {
  const registry = new ProviderRegistry();
  let groqCalls = 0;
  let geminiCalls = 0;

  registry.register(
    new GroqProvider({
      apiKey: 'gsk_test',
      ...(options.groqModels ? {models: options.groqModels} : {}),
      fetchFn: async () => {
        groqCalls += 1;
        return options.groqHandler();
      },
    }),
  );

  const mockGemini: GeminiInteractionsClient = {
    interactions: {
      create: (async () => {
        geminiCalls += 1;
        return options.geminiHandler();
      }) as unknown as GeminiInteractionsClient['interactions']['create'],
    },
  };
  registry.register(
    new GeminiProvider({
      apiKey: 'gem_test',
      clientFactory: () => mockGemini,
    }),
  );

  const auditRepo = new InMemoryAuditLogRepository();
  const projectRepo = new InMemoryProjectRepository();
  const projectService = new ProjectService({
    projectRepository: projectRepo,
    auditLogRepository: auditRepo,
  });
  const policyRepo = new TestRoutingPolicyRepo();
  const policyService = new RoutingPolicyService({
    routingPolicyRepository: policyRepo,
    projectService,
    auditLogRepository: auditRepo,
    providerRegistry: registry,
  });

  const orchestrator = new LLMOrchestrator({
    providerRegistry: registry,
    routingPolicyService: policyService,
  });

  return {
    orchestrator,
    policyRepo,
    getGroqCalls: () => groqCalls,
    getGeminiCalls: () => geminiCalls,
  };
}

describe('compatibility and failover eligibility rules', () => {
  it('blocks incompatible capabilities and oversized context windows', () => {
    const model: ModelDescriptor = {
      id: 'small-model',
      object: 'model',
      created: 0,
      ownedBy: 'test',
      provider: 'groq',
      maxContextTokens: 100,
      capabilities: {streaming: false, jsonMode: false, systemPrompt: false},
    };

    expect(checkModelCompatibility(model, {systemPrompt: true}, 10).compatible).toBe(false);
    expect(checkModelCompatibility(model, {streaming: true}, 10).compatible).toBe(false);
    expect(checkModelCompatibility(model, {jsonMode: true}, 10).compatible).toBe(false);
    expect(checkModelCompatibility(model, {}, 90, 20).compatible).toBe(false);
    expect(checkModelCompatibility(model, {}, 40, 20).compatible).toBe(true);
  });

  it('never fails over on permanent client/auth/model errors', () => {
    const makeErr = (category: ProviderErrorCategory, retryable: boolean) =>
      new ProviderError('err', {provider: 'groq', category, statusCode: 400, retryable});

    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.INVALID_REQUEST, false))).toBe(false);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.AUTHENTICATION, false))).toBe(false);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.MODEL_NOT_FOUND, false))).toBe(false);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.RATE_LIMIT, true))).toBe(true);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.TIMEOUT, true))).toBe(true);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.UNAVAILABLE, true))).toBe(true);
    expect(shouldFailoverOnError(makeErr(ProviderErrorCategory.UNCONFIGURED, true))).toBe(true);
  });
});

describe('LLMOrchestrator failover scenarios', () => {
  it('falls back to Gemini on primary 429, 503, and timeout', async () => {
    const failureModes = [
      () => new Response(JSON.stringify({error: {message: 'rate limit'}}), {status: 429}),
      () => new Response(JSON.stringify({error: {message: 'service unavailable'}}), {status: 503}),
    ];

    for (const makeResponse of failureModes) {
      const harness = createHarness({
        groqHandler: async () => makeResponse(),
        geminiHandler: async () => ({
          id: 'int_fb',
          model: 'gemini-helium',
          status: 'completed',
          output_text: 'Recovered via Gemini',
          usage: {total_input_tokens: 4, total_output_tokens: 3, total_tokens: 7},
        }),
      });

      const result = await harness.orchestrator.executeChatCompletion(
        {model: 'llama-3.3-70b-versatile', messages: [{role: 'user', content: 'hi'}]},
        {projectId: 'proj-1', timeoutMs: 5000},
      );

      expect(result.fallbackUsed).toBe(true);
      expect(result.response.provider).toBe('gemini');
      expect(result.response.choices[0]?.message.content).toBe('Recovered via Gemini');
      expect(result.attempts).toHaveLength(2);
      expect(result.attempts[0]?.outcome).toBe('error');
      expect(result.attempts[1]?.outcome).toBe('success');
      expect(harness.getGroqCalls()).toBe(1);
      expect(harness.getGeminiCalls()).toBe(1);
    }

    // Timeout scenario
    const timeoutHarness = createHarness({
      groqHandler: async () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new DOMException('Request timed out', 'TimeoutError')), 10);
        }),
      geminiHandler: async () => ({
        id: 'int_timeout_fb',
        model: 'gemini-helium',
        status: 'completed',
        output_text: 'Recovered after timeout',
        usage: {total_input_tokens: 4, total_output_tokens: 3, total_tokens: 7},
      }),
    });

    const timeoutResult = await timeoutHarness.orchestrator.executeChatCompletion(
      {model: 'llama-3.3-70b-versatile', messages: [{role: 'user', content: 'hi'}]},
      {projectId: 'proj-1', timeoutMs: 5000},
    );
    expect(timeoutResult.fallbackUsed).toBe(true);
    expect(timeoutResult.response.provider).toBe('gemini');
  });

  it('fails fast on 400 invalid request and 401 auth error without calling fallback', async () => {
    for (const status of [400, 401]) {
      const harness = createHarness({
        groqHandler: async () =>
          new Response(JSON.stringify({error: {message: `HTTP ${status} failure`}}), {status}),
        geminiHandler: async () => ({
          id: 'should_not_run',
          status: 'completed',
          output_text: 'Never reached',
        }),
      });

      await expect(
        harness.orchestrator.executeChatCompletion(
          {model: 'llama-3.3-70b-versatile', messages: [{role: 'user', content: 'hi'}]},
          {projectId: 'proj-1', timeoutMs: 5000},
        ),
      ).rejects.toBeInstanceOf(ProviderError);

      expect(harness.getGroqCalls()).toBe(1);
      expect(harness.getGeminiCalls()).toBe(0);
    }
  });

  it('throws AllProvidersFailedError when every eligible provider fails', async () => {
    const harness = createHarness({
      groqHandler: async () =>
        new Response(JSON.stringify({error: {message: 'Groq down'}}), {status: 503}),
      geminiHandler: async () => {
        const err = new Error('Gemini unavailable') as Error & {status: number};
        err.status = 503;
        throw err;
      },
    });

    await expect(
      harness.orchestrator.executeChatCompletion(
        {model: 'llama-3.3-70b-versatile', messages: [{role: 'user', content: 'hi'}]},
        {projectId: 'proj-1', timeoutMs: 5000},
      ),
    ).rejects.toBeInstanceOf(AllProvidersFailedError);

    expect(harness.getGroqCalls()).toBe(1);
    expect(harness.getGeminiCalls()).toBe(1);
  });

  it('skips incompatible fallback targets and supports auto routing mode', async () => {
    const tinyGroqModel: ModelDescriptor = {
      id: 'llama-3.3-70b-versatile',
      object: 'model',
      created: 0,
      ownedBy: 'meta',
      provider: 'groq',
      maxContextTokens: 20,
      capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
    };

    const harness = createHarness({
      groqModels: [tinyGroqModel],
      groqHandler: async () => new Response(JSON.stringify(makeGroqResult('nope')), {status: 200}),
      geminiHandler: async () => ({
        id: 'int_auto',
        model: 'gemini-helium',
        status: 'completed',
        output_text: 'Handled large prompt',
        usage: {total_input_tokens: 40, total_output_tokens: 3, total_tokens: 43},
      }),
    });

    const result = await harness.orchestrator.executeChatCompletion(
      {
        model: 'auto',
        messages: [{role: 'user', content: 'A'.repeat(200)}],
      },
      {projectId: 'proj-1', timeoutMs: 5000},
    );

    expect(result.response.provider).toBe('gemini');
    expect(result.attempts[0]?.outcome).toBe('skipped');
    expect(result.attempts[1]?.outcome).toBe('success');
    expect(harness.getGroqCalls()).toBe(0);
    expect(harness.getGeminiCalls()).toBe(1);
  });
});
