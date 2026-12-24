import type {
  ChatCompletionResponse,
  ProviderErrorCategory,
  ProviderName,
} from '@fallbackx/providers';

export interface RoutingTarget {
  provider: ProviderName;
  model: string;
  priority: number;
  timeoutMs?: number;
  enabled: boolean;
}

export interface RoutingCapabilityRequirements {
  streaming?: boolean;
  jsonMode?: boolean;
  systemPrompt?: boolean;
}

export interface RoutingPolicyRecord {
  id: string;
  projectId: string;
  version: number;
  name: string;
  enabled: boolean;
  targets: RoutingTarget[];
  maxFallbackAttempts: number;
  requireCapabilities: RoutingCapabilityRequirements;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicRoutingPolicy {
  id: string | null;
  projectId: string;
  version: number;
  name: string;
  enabled: boolean;
  targets: RoutingTarget[];
  maxFallbackAttempts: number;
  requireCapabilities: RoutingCapabilityRequirements;
  isDefault: boolean;
  updatedAt: string | null;
}

export interface UpsertRoutingPolicyInput {
  name: string;
  enabled: boolean;
  targets: RoutingTarget[];
  maxFallbackAttempts: number;
  requireCapabilities: RoutingCapabilityRequirements;
}

export interface RoutingPolicyRepository {
  findByProjectId(projectId: string): Promise<RoutingPolicyRecord | null>;
  upsertForProject(
    projectId: string,
    input: UpsertRoutingPolicyInput,
  ): Promise<RoutingPolicyRecord>;
}

export type RoutingAttemptOutcome = 'success' | 'error' | 'skipped';

export interface RoutingAttemptRecord {
  provider: ProviderName;
  model: string;
  outcome: RoutingAttemptOutcome;
  latencyMs: number;
  errorCategory?: ProviderErrorCategory;
  upstreamStatus?: number;
  retryable?: boolean;
  reason?: string;
}

export interface OrchestrationResult {
  response: ChatCompletionResponse;
  fallbackUsed: boolean;
  attempts: RoutingAttemptRecord[];
  routingPolicyVersion: number;
}

export const DEFAULT_FALLBACK_TARGETS: readonly RoutingTarget[] = [
  {
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    priority: 1,
    enabled: true,
  },
  {
    provider: 'gemini',
    model: 'gemini-helium',
    priority: 2,
    enabled: true,
  },
];

export function buildDefaultRoutingPolicy(
  projectId: string,
  targets: readonly RoutingTarget[] = DEFAULT_FALLBACK_TARGETS,
): PublicRoutingPolicy {
  return {
    id: null,
    projectId,
    version: 0,
    name: 'default',
    enabled: true,
    targets: targets.map((target) => ({...target})),
    maxFallbackAttempts: 3,
    requireCapabilities: {
      systemPrompt: true,
    },
    isDefault: true,
    updatedAt: null,
  };
}
