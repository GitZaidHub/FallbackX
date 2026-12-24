import {GoogleGenAI} from '@google/genai';
import {sanitizeErrorMessage, withTimeout} from '@fallbackx/shared';
import {
  ProviderError,
  ProviderErrorCategory,
  classifyHttpStatus,
} from '../errors';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  FinishReason,
  LLMProvider,
  ModelDescriptor,
  ProviderCallOptions,
  ProviderHealthResult,
} from '../types';

export const GEMINI_MODELS: readonly ModelDescriptor[] = [
  {
    id: 'gemini-helium',
    object: 'model',
    created: 1735000000,
    ownedBy: 'google',
    provider: 'gemini',
    maxContextTokens: 1_048_576,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
  {
    id: 'gemini-3.5-flash-lite',
    object: 'model',
    created: 1735000000,
    ownedBy: 'google',
    provider: 'gemini',
    maxContextTokens: 1_048_576,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
];

export interface GeminiUsage {
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_tokens?: number;
}

export interface GeminiInteractionResponse {
  id?: string;
  model?: string;
  status?: string;
  output_text?: string;
  usage?: GeminiUsage;
}

export interface GeminiStreamEvent {
  event_type: string;
  interaction?: {
    id?: string;
    model?: string;
    status?: string;
    usage?: GeminiUsage;
  };
  delta?: {
    type?: string;
    text?: string;
  };
}

export interface GeminiCreateParams {
  model: string;
  input:
    | string
    | Array<{
        type: 'user_input' | 'model_output';
        content: Array<{type: 'text'; text: string}>;
      }>;
  system_instruction?: string;
  generation_config?: Record<string, unknown>;
  store?: boolean;
  stream?: boolean;
}

export interface GeminiInteractionsClient {
  interactions: {
    create(params: GeminiCreateParams & {stream?: false}): Promise<GeminiInteractionResponse>;
    create(params: GeminiCreateParams & {stream: true}): Promise<AsyncIterable<GeminiStreamEvent>>;
  };
}

export interface GeminiProviderOptions {
  apiKey?: string;
  defaultTimeoutMs?: number;
  models?: readonly ModelDescriptor[];
  clientFactory?: (apiKey: string) => GeminiInteractionsClient;
}

function defaultClientFactory(apiKey: string): GeminiInteractionsClient {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
  });

  return ai as unknown as GeminiInteractionsClient;
}

export function convertMessagesForGemini(messages: readonly ChatMessage[]): {
  systemInstruction?: string;
  input: GeminiCreateParams['input'];
} {
  const systemParts: string[] = [];
  const conversational: ChatMessage[] = [];

  for (const message of messages) {
    if (message.role === 'system') {
      systemParts.push(message.content);
    } else {
      conversational.push(message);
    }
  }

  const systemInstruction = systemParts.length > 0 ? systemParts.join('\n\n') : undefined;

  if (conversational.length === 1 && conversational[0]?.role === 'user') {
    return {
      ...(systemInstruction ? {systemInstruction} : {}),
      input: conversational[0].content,
    };
  }

  if (conversational.length === 0) {
    return {
      ...(systemInstruction ? {systemInstruction} : {}),
      input: '',
    };
  }

  const input = conversational.map((message) => ({
    type: message.role === 'assistant' ? ('model_output' as const) : ('user_input' as const),
    content: [{type: 'text' as const, text: message.content}],
  }));

  return {
    ...(systemInstruction ? {systemInstruction} : {}),
    input,
  };
}

function normalizeGeminiFinishReason(status: string | undefined): FinishReason {
  switch (status) {
    case 'completed':
      return 'stop';
    case 'incomplete':
    case 'max_tokens':
      return 'length';
    case 'cancelled':
    case 'failed':
      return 'content_filter';
    default:
      return 'stop';
  }
}

function extractNumericStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  if ('status' in error && typeof error.status === 'number') {
    return error.status;
  }
  if ('statusCode' in error && typeof error.statusCode === 'number') {
    return error.statusCode;
  }
  return undefined;
}

function inferStatusFromMessage(message: string): number | undefined {
  const upper = message.toUpperCase();
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('429')) {
    return 429;
  }
  if (upper.includes('API_KEY_INVALID') || upper.includes('UNAUTHENTICATED') || upper.includes('401')) {
    return 401;
  }
  if (upper.includes('PERMISSION_DENIED') || upper.includes('403')) {
    return 403;
  }
  if (upper.includes('NOT_FOUND') || upper.includes('404')) {
    return 404;
  }
  if (upper.includes('INVALID_ARGUMENT') || upper.includes('400')) {
    return 400;
  }
  if (upper.includes('DEADLINE_EXCEEDED') || upper.includes('TIMED OUT')) {
    return 504;
  }
  if (upper.includes('UNAVAILABLE') || upper.includes('503')) {
    return 503;
  }
  return undefined;
}

export class GeminiProvider implements LLMProvider {
  public readonly name = 'gemini' as const;

  private readonly apiKey?: string;
  private readonly defaultTimeoutMs: number;
  private readonly catalog: readonly ModelDescriptor[];
  private readonly modelIdSet: ReadonlySet<string>;
  private readonly clientFactory: (apiKey: string) => GeminiInteractionsClient;
  private clientInstance?: GeminiInteractionsClient;

  constructor(options: GeminiProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.catalog = options.models ?? GEMINI_MODELS;
    this.modelIdSet = new Set(this.catalog.map((model) => model.id));
    this.clientFactory = options.clientFactory ?? defaultClientFactory;
  }

  listModels(): readonly ModelDescriptor[] {
    return this.catalog;
  }

  supportsModel(model: string): boolean {
    return this.modelIdSet.has(model);
  }

  private getClient(): GeminiInteractionsClient {
    if (!this.apiKey) {
      throw new ProviderError('Gemini provider is not configured (missing GEMINI_API_KEY)', {
        provider: this.name,
        category: ProviderErrorCategory.UNCONFIGURED,
        statusCode: 503,
        retryable: true,
      });
    }

    if (!this.clientInstance) {
      this.clientInstance = this.clientFactory(this.apiKey);
    }
    return this.clientInstance;
  }

  private mapError(error: unknown, timeoutMs: number): never {
    if (error instanceof ProviderError) {
      throw error;
    }

    const message = sanitizeErrorMessage(error);
    if (message.toLowerCase().includes('timed out')) {
      throw new ProviderError(`Gemini request timed out after ${timeoutMs}ms`, {
        provider: this.name,
        category: ProviderErrorCategory.TIMEOUT,
        statusCode: 504,
        retryable: true,
      });
    }

    const upstreamStatus = extractNumericStatus(error) ?? inferStatusFromMessage(message);
    if (upstreamStatus !== undefined) {
      const classification = classifyHttpStatus(upstreamStatus);
      throw new ProviderError(message || `Gemini request failed with HTTP ${upstreamStatus}`, {
        provider: this.name,
        category: classification.category,
        statusCode: classification.clientStatusCode,
        upstreamStatus,
        retryable: classification.retryable,
      });
    }

    throw new ProviderError(`Gemini network error: ${message}`, {
      provider: this.name,
      category: ProviderErrorCategory.NETWORK,
      statusCode: 503,
      retryable: true,
    });
  }

  private buildParams(
    request: ChatCompletionRequest,
    stream: boolean,
  ): GeminiCreateParams {
    const {systemInstruction, input} = convertMessagesForGemini(request.messages);
    const generationConfig: Record<string, unknown> = {};

    // Omit deprecated temperature/top_p on Gemini Helium / Gemini 3.5+ models.
    if (request.maxTokens !== undefined) {
      generationConfig.max_output_tokens = request.maxTokens;
    }

    return {
      model: request.model,
      input,
      ...(systemInstruction ? {system_instruction: systemInstruction} : {}),
      ...(Object.keys(generationConfig).length > 0
        ? {generation_config: generationConfig}
        : {}),
      store: false,
      stream,
    };
  }

  async chatCompletion(
    request: ChatCompletionRequest,
    options: ProviderCallOptions = {},
  ): Promise<ChatCompletionResponse> {
    const client = this.getClient();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const startedAt = performance.now();

    try {
      const params = this.buildParams(request, false) as GeminiCreateParams & {stream: false};
      const interaction = await withTimeout(
        client.interactions.create(params),
        timeoutMs,
        'gemini.interactions.create',
      );

      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
      const promptTokens = interaction.usage?.total_input_tokens ?? 0;
      const completionTokens = interaction.usage?.total_output_tokens ?? 0;
      const totalTokens = interaction.usage?.total_tokens ?? promptTokens + completionTokens;

      return {
        id: interaction.id ?? `chatcmpl_gemini_${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: interaction.model ?? request.model,
        provider: this.name,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: interaction.output_text ?? '',
            },
            finishReason: normalizeGeminiFinishReason(interaction.status),
          },
        ],
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
        },
        latencyMs,
      };
    } catch (error) {
      this.mapError(error, timeoutMs);
    }
  }

  async *streamCompletion(
    request: ChatCompletionRequest,
    options: ProviderCallOptions = {},
  ): AsyncGenerator<ChatCompletionChunk, void, undefined> {
    const client = this.getClient();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    try {
      const params = this.buildParams(request, true) as GeminiCreateParams & {stream: true};
      const stream = await withTimeout(
        client.interactions.create(params),
        timeoutMs,
        'gemini.interactions.stream',
      );

      let streamId = `chatcmpl_gemini_${Date.now()}`;
      let streamModel = request.model;
      let sentRole = false;

      for await (const event of stream) {
        if (event.interaction?.id) {
          streamId = event.interaction.id;
        }
        if (event.interaction?.model) {
          streamModel = event.interaction.model;
        }

        if (event.event_type === 'step.delta' && event.delta?.type === 'text' && event.delta.text) {
          const includeRole = !sentRole;
          sentRole = true;

          yield {
            id: streamId,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: streamModel,
            provider: this.name,
            choices: [
              {
                index: 0,
                delta: {
                  ...(includeRole ? {role: 'assistant' as const} : {}),
                  content: event.delta.text,
                },
                finishReason: null,
              },
            ],
          };
        } else if (event.event_type === 'interaction.completed') {
          const usage = event.interaction?.usage;
          yield {
            id: streamId,
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: streamModel,
            provider: this.name,
            choices: [
              {
                index: 0,
                delta: {},
                finishReason: normalizeGeminiFinishReason(event.interaction?.status ?? 'completed'),
              },
            ],
            ...(usage
              ? {
                  usage: {
                    promptTokens: usage.total_input_tokens ?? 0,
                    completionTokens: usage.total_output_tokens ?? 0,
                    totalTokens:
                      usage.total_tokens ??
                      (usage.total_input_tokens ?? 0) + (usage.total_output_tokens ?? 0),
                  },
                }
              : {}),
          };
        }
      }
    } catch (error) {
      this.mapError(error, timeoutMs);
    }
  }

  async healthCheck(timeoutMs: number): Promise<ProviderHealthResult> {
    const checkedAt = new Date().toISOString();
    if (!this.apiKey) {
      return {
        provider: this.name,
        status: 'unconfigured',
        latencyMs: 0,
        checkedAt,
        error: 'GEMINI_API_KEY is not configured',
      };
    }

    const startedAt = performance.now();
    try {
      const client = this.getClient();
      await withTimeout(
        client.interactions.create({
          model: 'gemini-helium',
          input: 'ping',
          store: false,
          stream: false,
        }),
        timeoutMs,
        'gemini.healthCheck',
      );

      return {
        provider: this.name,
        status: 'up',
        latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
        checkedAt,
      };
    } catch (error) {
      return {
        provider: this.name,
        status: 'down',
        latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
        checkedAt,
        error: sanitizeErrorMessage(error),
      };
    }
  }
}
