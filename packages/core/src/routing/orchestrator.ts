import {
  ProviderError,
  ProviderErrorCategory,
  type ChatCompletionRequest,
  type ModelDescriptor,
  type ProviderRegistry,
} from '@fallbackx/providers';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import {
  checkModelCompatibility,
  deriveCapabilityRequirements,
  estimatePromptTokens,
} from './compatibility';
import type {RoutingPolicyService} from './policy-service';
import type {
  OrchestrationResult,
  PublicRoutingPolicy,
  RoutingAttemptRecord,
  RoutingTarget,
} from './types';

export const AUTO_MODEL_ID = 'auto';

export interface OrchestratorExecuteOptions {
  projectId: string;
  timeoutMs: number;
  requestId?: string;
  signal?: AbortSignal;
  jsonMode?: boolean;
}

export class AllProvidersFailedError extends GatewayError {
  public readonly attempts: RoutingAttemptRecord[];
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    attempts: RoutingAttemptRecord[],
    statusCode = 503,
    retryAfterMs?: number,
  ) {
    super(
      message,
      statusCode === 429 ? GatewayErrorCode.RATE_LIMITED : GatewayErrorCode.PROVIDER_ERROR,
      statusCode,
      true,
    );
    this.name = 'AllProvidersFailedError';
    this.attempts = attempts;
    if (retryAfterMs !== undefined) {
      this.retryAfterMs = retryAfterMs;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const NON_FAILOVER_CATEGORIES = new Set<ProviderErrorCategory>([
  ProviderErrorCategory.INVALID_REQUEST,
  ProviderErrorCategory.AUTHENTICATION,
  ProviderErrorCategory.MODEL_NOT_FOUND,
]);

export function shouldFailoverOnError(error: ProviderError): boolean {
  if (NON_FAILOVER_CATEGORIES.has(error.category)) {
    return false;
  }
  return error.retryable || error.category === ProviderErrorCategory.UNCONFIGURED;
}

export interface LLMOrchestratorDependencies {
  providerRegistry: ProviderRegistry;
  routingPolicyService: RoutingPolicyService;
}

export class LLMOrchestrator {
  private readonly registry: ProviderRegistry;
  private readonly policyService: RoutingPolicyService;

  constructor(deps: LLMOrchestratorDependencies) {
    this.registry = deps.providerRegistry;
    this.policyService = deps.routingPolicyService;
  }

  private buildCandidateChain(
    requestedModel: string,
    policy: PublicRoutingPolicy,
  ): RoutingTarget[] {
    const enabledPolicyTargets = [...policy.targets]
      .filter((target) => target.enabled)
      .sort((a, b) => a.priority - b.priority);

    if (requestedModel === AUTO_MODEL_ID) {
      if (!policy.enabled || enabledPolicyTargets.length === 0) {
        throw new GatewayError(
          'Auto routing requires an enabled routing policy with at least one active target',
          GatewayErrorCode.SERVICE_UNAVAILABLE,
          503,
          true,
        );
      }
      return enabledPolicyTargets;
    }

    // Validate requested model exists before building fallback chain.
    const primaryProvider = this.registry.resolveForModel(requestedModel);
    const primaryTarget: RoutingTarget = {
      provider: primaryProvider.name,
      model: requestedModel,
      priority: 0,
      enabled: true,
    };

    if (!policy.enabled) {
      return [primaryTarget];
    }

    const candidates: RoutingTarget[] = [primaryTarget];
    const seen = new Set<string>([`${primaryTarget.provider}:${primaryTarget.model}`]);

    for (const target of enabledPolicyTargets) {
      const key = `${target.provider}:${target.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(target);
      }
    }

    return candidates;
  }

  private findModelDescriptor(
    providerName: RoutingTarget['provider'],
    modelId: string,
  ): ModelDescriptor | undefined {
    const provider = this.registry.get(providerName);
    if (!provider) {
      return undefined;
    }
    return provider.listModels().find((model) => model.id === modelId);
  }

  async executeChatCompletion(
    request: ChatCompletionRequest,
    options: OrchestratorExecuteOptions,
  ): Promise<OrchestrationResult> {
    const policy = await this.policyService.resolveEffectivePolicy(options.projectId);
    const candidates = this.buildCandidateChain(request.model, policy);

    const estimatedInputTokens = estimatePromptTokens(request.messages);
    const requirements = deriveCapabilityRequirements(
      request.messages,
      policy.requireCapabilities,
      {
        stream: Boolean(request.stream),
        jsonMode: Boolean(options.jsonMode),
      },
    );

    const maxAttempts = 1 + Math.max(0, policy.maxFallbackAttempts);
    const attempts: RoutingAttemptRecord[] = [];
    let executedAttempts = 0;
    let failedAttempts = 0;
    let lastError: ProviderError | undefined;

    for (const target of candidates) {
      if (executedAttempts >= maxAttempts) {
        break;
      }

      const provider = this.registry.get(target.provider);
      if (!provider) {
        attempts.push({
          provider: target.provider,
          model: target.model,
          outcome: 'skipped',
          latencyMs: 0,
          reason: 'Provider is not registered',
        });
        continue;
      }

      const descriptor = this.findModelDescriptor(target.provider, target.model);
      if (!descriptor) {
        attempts.push({
          provider: target.provider,
          model: target.model,
          outcome: 'skipped',
          latencyMs: 0,
          reason: 'Model is not supported by provider',
        });
        continue;
      }

      const compatibility = checkModelCompatibility(
        descriptor,
        requirements,
        estimatedInputTokens,
        request.maxTokens ?? 0,
      );

      if (!compatibility.compatible) {
        attempts.push({
          provider: target.provider,
          model: target.model,
          outcome: 'skipped',
          latencyMs: 0,
          reason: compatibility.reason,
        });
        continue;
      }

      executedAttempts += 1;
      const attemptStart = performance.now();
      const attemptTimeoutMs =
        target.timeoutMs !== undefined
          ? Math.min(target.timeoutMs, options.timeoutMs)
          : options.timeoutMs;

      try {
        const response = await provider.chatCompletion(
          {
            ...request,
            model: target.model,
          },
          {
            timeoutMs: attemptTimeoutMs,
            requestId: options.requestId,
            signal: options.signal,
          },
        );

        attempts.push({
          provider: target.provider,
          model: target.model,
          outcome: 'success',
          latencyMs: response.latencyMs,
        });

        return {
          response,
          fallbackUsed: failedAttempts > 0,
          attempts,
          routingPolicyVersion: policy.version,
        };
      } catch (error) {
        const elapsedMs = Math.round((performance.now() - attemptStart) * 100) / 100;

        if (!(error instanceof ProviderError)) {
          throw error;
        }

        lastError = error;
        failedAttempts += 1;
        attempts.push({
          provider: target.provider,
          model: target.model,
          outcome: 'error',
          latencyMs: elapsedMs,
          errorCategory: error.category,
          upstreamStatus: error.upstreamStatus,
          retryable: error.retryable,
          reason: error.message,
        });

        // Permanent client/auth/model errors must fail fast without switching providers.
        if (!shouldFailoverOnError(error)) {
          throw error;
        }
      }
    }

    if (executedAttempts === 0) {
      throw new GatewayError(
        'No compatible provider models are available for this request',
        GatewayErrorCode.INVALID_REQUEST,
        400,
        true,
      );
    }

    const statusCode =
      lastError?.category === ProviderErrorCategory.RATE_LIMIT ? 429 : 503;

    throw new AllProvidersFailedError(
      'All configured LLM providers failed to complete the request',
      attempts,
      statusCode,
      lastError?.retryAfterMs,
    );
  }
}
