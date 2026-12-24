import {sanitizeErrorMessage} from '@fallbackx/shared';
import {
  ProviderError,
  ProviderErrorCategory,
  classifyHttpStatus,
  parseRetryAfterMs,
} from '../errors';
import {assertSafeProviderBaseUrl} from '../security';
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  FinishReason,
  LLMProvider,
  ModelDescriptor,
  ProviderCallOptions,
  ProviderHealthResult,
} from '../types';

export const GROQ_DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';

export const GROQ_MODELS: readonly ModelDescriptor[] = [
  {
    id: 'llama-3.3-70b-versatile',
    object: 'model',
    created: 1733443200,
    ownedBy: 'meta',
    provider: 'groq',
    maxContextTokens: 131072,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
  {
    id: 'llama-3.1-8b-instant',
    object: 'model',
    created: 1721779200,
    ownedBy: 'meta',
    provider: 'groq',
    maxContextTokens: 131072,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
  {
    id: 'mixtral-8x7b-32768',
    object: 'model',
    created: 1706745600,
    ownedBy: 'mistral',
    provider: 'groq',
    maxContextTokens: 32768,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
  {
    id: 'gemma2-9b-it',
    object: 'model',
    created: 1719446400,
    ownedBy: 'google',
    provider: 'groq',
    maxContextTokens: 8192,
    capabilities: {streaming: true, jsonMode: true, systemPrompt: true},
  },
];

export interface GroqProviderOptions {
  apiKey?: string;
  baseUrl?: string;
  defaultTimeoutMs?: number;
  allowInsecureHttp?: boolean;
  allowedHosts?: readonly string[];
  fetchFn?: typeof fetch;
  models?: readonly ModelDescriptor[];
}

interface GroqRawResponse {
  id?: string;
  created?: number;
  model?: string;
  choices?: Array<{
    index?: number;
    message?: {
      role?: string;
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface GroqRawStreamChunk {
  id?: string;
  created?: number;
  model?: string;
  choices?: Array<{
    index?: number;
    delta?: {
      role?: string;
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  x_groq?: {
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
    };
  };
}

interface GroqRawErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: string;
  };
}

function normalizeFinishReason(raw: string | null | undefined): FinishReason {
  switch (raw) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'content_filter':
      return 'content_filter';
    case 'tool_calls':
      return 'tool_calls';
    default:
      return 'unknown';
  }
}

function buildAbortSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): {signal: AbortSignal; cleanup: () => void} {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Groq request timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);
  timer.unref?.();

  const onExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, {once: true});
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function extractUpstreamErrorMessage(rawText: string, status: number): string {
  try {
    const parsed = JSON.parse(rawText) as GroqRawErrorBody;
    const message = parsed.error?.message;
    if (typeof message === 'string' && message.trim().length > 0) {
      return sanitizeErrorMessage(new Error(message));
    }
  } catch {
    // Upstream returned non-JSON error body; fall through to generic message.
  }
  return `Groq upstream request failed with HTTP ${status}`;
}

export class GroqProvider implements LLMProvider {
  public readonly name = 'groq' as const;

  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly catalog: readonly ModelDescriptor[];
  private readonly modelIdSet: ReadonlySet<string>;

  constructor(options: GroqProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.baseUrl = assertSafeProviderBaseUrl(options.baseUrl ?? GROQ_DEFAULT_BASE_URL, {
      allowInsecureHttp: options.allowInsecureHttp,
      allowedHosts: options.allowedHosts,
    });
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.fetchFn = options.fetchFn ?? fetch;
    this.catalog = options.models ?? GROQ_MODELS;
    this.modelIdSet = new Set(this.catalog.map((model) => model.id));
  }

  listModels(): readonly ModelDescriptor[] {
    return this.catalog;
  }

  supportsModel(model: string): boolean {
    return this.modelIdSet.has(model);
  }

  private requireApiKey(): string {
    if (!this.apiKey) {
      throw new ProviderError('Groq provider is not configured (missing GROQ_API_KEY)', {
        provider: this.name,
        category: ProviderErrorCategory.UNCONFIGURED,
        statusCode: 503,
        retryable: true,
      });
    }
    return this.apiKey;
  }

  private buildRequestBody(request: ChatCompletionRequest, stream: boolean): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.name ? {name: message.name} : {}),
      })),
      stream,
    };

    if (request.temperature !== undefined) {
      payload.temperature = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      payload.max_tokens = request.maxTokens;
    }
    if (request.topP !== undefined) {
      payload.top_p = request.topP;
    }
    if (request.stop !== undefined) {
      payload.stop = request.stop;
    }
    if (request.user !== undefined) {
      payload.user = request.user;
    }

    return payload;
  }

  private handleFetchError(error: unknown, timeoutMs: number): never {
    if (error instanceof ProviderError) {
      throw error;
    }

    const isTimeout =
      error instanceof Error &&
      (error.name === 'TimeoutError' ||
        (error.name === 'AbortError' && error.message.toLowerCase().includes('timed out')));

    if (isTimeout) {
      throw new ProviderError(`Groq request timed out after ${timeoutMs}ms`, {
        provider: this.name,
        category: ProviderErrorCategory.TIMEOUT,
        statusCode: 504,
        retryable: true,
      });
    }

    if (error instanceof Error && error.name === 'AbortError') {
      throw new ProviderError('Groq request was aborted', {
        provider: this.name,
        category: ProviderErrorCategory.TIMEOUT,
        statusCode: 504,
        retryable: true,
      });
    }

    throw new ProviderError(`Groq network error: ${sanitizeErrorMessage(error)}`, {
      provider: this.name,
      category: ProviderErrorCategory.NETWORK,
      statusCode: 503,
      retryable: true,
    });
  }

  private async throwForHttpError(response: Response): Promise<never> {
    const rawBody = await response.text().catch(() => '');
    const classification = classifyHttpStatus(response.status);
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    const message = extractUpstreamErrorMessage(rawBody, response.status);

    throw new ProviderError(message, {
      provider: this.name,
      category: classification.category,
      statusCode: classification.clientStatusCode,
      upstreamStatus: response.status,
      retryable: classification.retryable,
      ...(retryAfterMs !== undefined ? {retryAfterMs} : {}),
    });
  }

  async chatCompletion(
    request: ChatCompletionRequest,
    options: ProviderCallOptions = {},
  ): Promise<ChatCompletionResponse> {
    const apiKey = this.requireApiKey();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const {signal, cleanup} = buildAbortSignal(timeoutMs, options.signal);
    const startedAt = performance.now();

    try {
      const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          ...(options.requestId ? {'x-request-id': options.requestId} : {}),
        },
        body: JSON.stringify(this.buildRequestBody(request, false)),
        signal,
      });

      if (!response.ok) {
        await this.throwForHttpError(response);
      }

      const raw = (await response.json()) as GroqRawResponse;
      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;

      const promptTokens = raw.usage?.prompt_tokens ?? 0;
      const completionTokens = raw.usage?.completion_tokens ?? 0;
      const totalTokens = raw.usage?.total_tokens ?? promptTokens + completionTokens;

      return {
        id: raw.id ?? `chatcmpl_groq_${Date.now()}`,
        object: 'chat.completion',
        created: raw.created ?? Math.floor(Date.now() / 1000),
        model: raw.model ?? request.model,
        provider: this.name,
        choices: (raw.choices ?? []).map((choice, idx) => ({
          index: choice.index ?? idx,
          message: {
            role: 'assistant',
            content: choice.message?.content ?? '',
          },
          finishReason: normalizeFinishReason(choice.finish_reason),
        })),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
        },
        latencyMs,
      };
    } catch (error) {
      this.handleFetchError(error, timeoutMs);
    } finally {
      cleanup();
    }
  }

  async *streamCompletion(
    request: ChatCompletionRequest,
    options: ProviderCallOptions = {},
  ): AsyncGenerator<ChatCompletionChunk, void, undefined> {
    const apiKey = this.requireApiKey();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const {signal, cleanup} = buildAbortSignal(timeoutMs, options.signal);

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const response = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          accept: 'text/event-stream',
          ...(options.requestId ? {'x-request-id': options.requestId} : {}),
        },
        body: JSON.stringify(this.buildRequestBody(request, true)),
        signal,
      });

      if (!response.ok) {
        await this.throwForHttpError(response);
      }

      if (!response.body) {
        throw new ProviderError('Groq returned an empty streaming response body', {
          provider: this.name,
          category: ProviderErrorCategory.UNAVAILABLE,
          statusCode: 502,
          retryable: true,
        });
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const {done, value} = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, {stream: true});
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) {
            continue;
          }

          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') {
            return;
          }

          let raw: GroqRawStreamChunk;
          try {
            raw = JSON.parse(data) as GroqRawStreamChunk;
          } catch {
            continue;
          }

          const rawUsage = raw.x_groq?.usage;
          yield {
            id: raw.id ?? `chatcmpl_groq_${Date.now()}`,
            object: 'chat.completion.chunk',
            created: raw.created ?? Math.floor(Date.now() / 1000),
            model: raw.model ?? request.model,
            provider: this.name,
            choices: (raw.choices ?? []).map((choice, idx) => ({
              index: choice.index ?? idx,
              delta: {
                ...(choice.delta?.role === 'assistant' ? {role: 'assistant' as const} : {}),
                ...(typeof choice.delta?.content === 'string'
                  ? {content: choice.delta.content}
                  : {}),
              },
              finishReason:
                choice.finish_reason !== undefined && choice.finish_reason !== null
                  ? normalizeFinishReason(choice.finish_reason)
                  : null,
            })),
            ...(rawUsage
              ? {
                  usage: {
                    promptTokens: rawUsage.prompt_tokens ?? 0,
                    completionTokens: rawUsage.completion_tokens ?? 0,
                    totalTokens:
                      rawUsage.total_tokens ??
                      (rawUsage.prompt_tokens ?? 0) + (rawUsage.completion_tokens ?? 0),
                  },
                }
              : {}),
          };
        }
      }
    } catch (error) {
      this.handleFetchError(error, timeoutMs);
    } finally {
      cleanup();
      if (reader) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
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
        error: 'GROQ_API_KEY is not configured',
      };
    }

    const startedAt = performance.now();
    const {signal, cleanup} = buildAbortSignal(timeoutMs);

    try {
      const response = await this.fetchFn(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
        },
        signal,
      });

      const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
      if (!response.ok) {
        return {
          provider: this.name,
          status: 'down',
          latencyMs,
          checkedAt,
          error: `HTTP ${response.status}`,
        };
      }

      return {
        provider: this.name,
        status: 'up',
        latencyMs,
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
    } finally {
      cleanup();
    }
  }
}
