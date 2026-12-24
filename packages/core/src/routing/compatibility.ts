import type {ChatMessage, ModelDescriptor} from '@fallbackx/providers';
import type {RoutingCapabilityRequirements} from './types';

export interface CompatibilityResult {
  compatible: boolean;
  reason?: string;
}

// Conservative ~4 chars per token estimate + small per-message framing overhead.
export function estimatePromptTokens(messages: readonly ChatMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += message.content.length + (message.name?.length ?? 0) + 16;
  }
  return Math.ceil(chars / 4);
}

export function deriveCapabilityRequirements(
  messages: readonly ChatMessage[],
  policyRequirements: RoutingCapabilityRequirements,
  options: {stream?: boolean; jsonMode?: boolean} = {},
): RoutingCapabilityRequirements {
  const hasSystemMessage = messages.some((message) => message.role === 'system');
  return {
    systemPrompt: hasSystemMessage || Boolean(policyRequirements.systemPrompt),
    streaming: Boolean(options.stream) || Boolean(policyRequirements.streaming),
    jsonMode: Boolean(options.jsonMode) || Boolean(policyRequirements.jsonMode),
  };
}

export function checkModelCompatibility(
  model: ModelDescriptor,
  requirements: RoutingCapabilityRequirements,
  estimatedInputTokens: number,
  requestedMaxOutputTokens = 0,
): CompatibilityResult {
  if (requirements.systemPrompt && !model.capabilities.systemPrompt) {
    return {compatible: false, reason: 'Model does not support system prompts'};
  }

  if (requirements.streaming && !model.capabilities.streaming) {
    return {compatible: false, reason: 'Model does not support streaming'};
  }

  if (requirements.jsonMode && !model.capabilities.jsonMode) {
    return {compatible: false, reason: 'Model does not support JSON mode'};
  }

  const requiredTokens = estimatedInputTokens + requestedMaxOutputTokens;
  if (requiredTokens > model.maxContextTokens) {
    return {
      compatible: false,
      reason: `Estimated tokens (${requiredTokens}) exceed model context window (${model.maxContextTokens})`,
    };
  }

  return {compatible: true};
}
