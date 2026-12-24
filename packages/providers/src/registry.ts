import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {LLMProvider, ModelDescriptor, ProviderName} from './types';

export class ProviderRegistry {
  private readonly providers = new Map<ProviderName, LLMProvider>();

  register(provider: LLMProvider): void {
    this.providers.set(provider.name, provider);
  }

  get(name: ProviderName): LLMProvider | undefined {
    return this.providers.get(name);
  }

  listProviders(): LLMProvider[] {
    return Array.from(this.providers.values());
  }

  listModels(): ModelDescriptor[] {
    const models: ModelDescriptor[] = [];
    for (const provider of this.providers.values()) {
      models.push(...provider.listModels());
    }
    return models;
  }

  resolveForModel(model: string): LLMProvider {
    for (const provider of this.providers.values()) {
      if (provider.supportsModel(model)) {
        return provider;
      }
    }

    throw new GatewayError(
      `Unsupported model: ${model}`,
      GatewayErrorCode.MODEL_NOT_FOUND,
      404,
      true,
    );
  }
}
