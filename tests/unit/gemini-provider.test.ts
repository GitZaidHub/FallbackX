import {describe, expect, it} from 'vitest';
import {
  GeminiProvider,
  ProviderErrorCategory,
  convertMessagesForGemini,
  type GeminiCreateParams,
  type GeminiInteractionsClient,
  type GeminiStreamEvent,
} from '@fallbackx/providers';

function createMockClient(
  handler: (params: GeminiCreateParams) => Promise<unknown>,
): GeminiInteractionsClient {
  return {
    interactions: {
      create: handler as GeminiInteractionsClient['interactions']['create'],
    },
  };
}

describe('convertMessagesForGemini', () => {
  it('maps single user message with system instructions cleanly', () => {
    const result = convertMessagesForGemini([
      {role: 'system', content: 'Be concise.'},
      {role: 'system', content: 'Use plain English.'},
      {role: 'user', content: 'Explain circuit breakers.'},
    ]);

    expect(result.systemInstruction).toBe('Be concise.\n\nUse plain English.');
    expect(result.input).toBe('Explain circuit breakers.');
  });

  it('maps multi-turn conversations into user_input and model_output steps', () => {
    const result = convertMessagesForGemini([
      {role: 'system', content: 'System rule.'},
      {role: 'user', content: 'Hi'},
      {role: 'assistant', content: 'Hello!'},
      {role: 'user', content: 'Who are you?'},
    ]);

    expect(result.systemInstruction).toBe('System rule.');
    expect(result.input).toEqual([
      {type: 'user_input', content: [{type: 'text', text: 'Hi'}]},
      {type: 'model_output', content: [{type: 'text', text: 'Hello!'}]},
      {type: 'user_input', content: [{type: 'text', text: 'Who are you?'}]},
    ]);
  });
});

describe('GeminiProvider adapter', () => {
  it('calls Interactions API with store=false, omits deprecated sampling params, and normalizes response', async () => {
    let capturedParams: GeminiCreateParams | undefined;

    const provider = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () =>
        createMockClient(async (params) => {
          capturedParams = params;
          return {
            id: 'int_abc123',
            model: 'gemini-helium',
            status: 'completed',
            output_text: 'Circuit breakers stop cascading failures.',
            usage: {
              total_input_tokens: 18,
              total_output_tokens: 9,
              total_tokens: 27,
            },
          };
        }),
    });

    const response = await provider.chatCompletion({
      model: 'gemini-helium',
      messages: [
        {role: 'system', content: 'Be brief.'},
        {role: 'user', content: 'Define circuit breaker'},
      ],
      temperature: 0.7,
      topP: 0.9,
      maxTokens: 256,
    });

    expect(capturedParams).toBeDefined();
    expect(capturedParams?.store).toBe(false);
    expect(capturedParams?.system_instruction).toBe('Be brief.');
    expect(capturedParams?.input).toBe('Define circuit breaker');
    expect(capturedParams?.generation_config).toEqual({max_output_tokens: 256});
    expect(capturedParams?.generation_config).not.toHaveProperty('temperature');
    expect(capturedParams?.generation_config).not.toHaveProperty('top_p');

    expect(response.provider).toBe('gemini');
    expect(response.id).toBe('int_abc123');
    expect(response.object).toBe('chat.completion');
    expect(response.choices[0]?.message).toEqual({
      role: 'assistant',
      content: 'Circuit breakers stop cascading failures.',
    });
    expect(response.choices[0]?.finishReason).toBe('stop');
    expect(response.usage).toEqual({
      promptTokens: 18,
      completionTokens: 9,
      totalTokens: 27,
    });
    expect(response.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('classifies rate limit, auth, invalid argument, timeout, and unconfigured errors', async () => {
    const unconfigured = new GeminiProvider();
    await expect(
      unconfigured.chatCompletion({
        model: 'gemini-helium',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.UNCONFIGURED,
      statusCode: 503,
    });
    expect((await unconfigured.healthCheck(500)).status).toBe('unconfigured');

    const rateLimited = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () =>
        createMockClient(async () => {
          throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded');
        }),
    });
    await expect(
      rateLimited.chatCompletion({
        model: 'gemini-helium',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.RATE_LIMIT,
      retryable: true,
      statusCode: 429,
    });

    const invalidArg = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () =>
        createMockClient(async () => {
          const err = new Error('INVALID_ARGUMENT: bad input') as Error & {status: number};
          err.status = 400;
          throw err;
        }),
    });
    await expect(
      invalidArg.chatCompletion({
        model: 'gemini-helium',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.INVALID_REQUEST,
      retryable: false,
      statusCode: 400,
    });

    const badAuth = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () =>
        createMockClient(async () => {
          throw new Error('API_KEY_INVALID: invalid credentials');
        }),
    });
    await expect(
      badAuth.chatCompletion({
        model: 'gemini-helium',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.AUTHENTICATION,
      retryable: false,
    });

    const slow = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () => createMockClient(() => new Promise(() => undefined)),
    });
    await expect(
      slow.chatCompletion(
        {model: 'gemini-helium', messages: [{role: 'user', content: 'hi'}]},
        {timeoutMs: 30},
      ),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.TIMEOUT,
      retryable: true,
      statusCode: 504,
    });
  });

  it('normalizes streaming events and reports health check status', async () => {
    const events: GeminiStreamEvent[] = [
      {event_type: 'interaction.created', interaction: {id: 'int_stream_1', model: 'gemini-helium'}},
      {event_type: 'step.delta', delta: {type: 'text', text: 'Hello '}},
      {event_type: 'step.delta', delta: {type: 'text', text: 'world!'}},
      {
        event_type: 'interaction.completed',
        interaction: {
          id: 'int_stream_1',
          model: 'gemini-helium',
          status: 'completed',
          usage: {total_input_tokens: 5, total_output_tokens: 3, total_tokens: 8},
        },
      },
    ];

    const provider = new GeminiProvider({
      apiKey: 'test_gemini_key',
      clientFactory: () =>
        createMockClient(async (params) => {
          if (params.stream) {
            return (async function* () {
              for (const event of events) {
                yield event;
              }
            })();
          }
          return {id: 'health_1', status: 'completed', output_text: 'pong'};
        }),
    });

    expect((await provider.healthCheck(500)).status).toBe('up');

    const chunks = [];
    for await (const chunk of provider.streamCompletion({
      model: 'gemini-helium',
      messages: [{role: 'user', content: 'Say hello'}],
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.choices[0]?.delta).toEqual({role: 'assistant', content: 'Hello '});
    expect(chunks[1]?.choices[0]?.delta).toEqual({content: 'world!'});
    expect(chunks[2]?.choices[0]?.finishReason).toBe('stop');
    expect(chunks[2]?.usage?.totalTokens).toBe(8);
  });
});
