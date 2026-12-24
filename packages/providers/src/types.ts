export type ProviderName = 'groq' | 'gemini' | 'openai' | 'anthropic';

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  name?: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string | string[];
  stream?: boolean;
  user?: string;
}

export type FinishReason = 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'unknown';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatCompletionChoice {
  index: number;
  message: {
    role: 'assistant';
    content: string;
  };
  finishReason: FinishReason;
}

export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  provider: ProviderName;
  choices: ChatCompletionChoice[];
  usage: TokenUsage;
  latencyMs: number;
}

export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  provider: ProviderName;
  choices: Array<{
    index: number;
    delta: {
      role?: 'assistant';
      content?: string;
    };
    finishReason: FinishReason | null;
  }>;
  usage?: TokenUsage;
}

export interface ModelCapabilities {
  streaming: boolean;
  jsonMode: boolean;
  systemPrompt: boolean;
}

export interface ModelDescriptor {
  id: string;
  object: 'model';
  created: number;
  ownedBy: string;
  provider: ProviderName;
  maxContextTokens: number;
  capabilities: ModelCapabilities;
}

export interface ProviderHealthResult {
  provider: ProviderName;
  status: 'up' | 'down' | 'unconfigured';
  latencyMs: number;
  checkedAt: string;
  error?: string;
}

export interface ProviderCallOptions {
  timeoutMs?: number;
  requestId?: string;
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly name: ProviderName;
  listModels(): readonly ModelDescriptor[];
  supportsModel(model: string): boolean;
  chatCompletion(
    request: ChatCompletionRequest,
    options?: ProviderCallOptions,
  ): Promise<ChatCompletionResponse>;
  streamCompletion(
    request: ChatCompletionRequest,
    options?: ProviderCallOptions,
  ): AsyncGenerator<ChatCompletionChunk, void, undefined>;
  healthCheck(timeoutMs: number): Promise<ProviderHealthResult>;
}
