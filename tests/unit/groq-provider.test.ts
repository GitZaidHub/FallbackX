import {describe, expect, it} from 'vitest';
import {
  GroqProvider,
  ProviderError,
  ProviderErrorCategory,
  assertSafeProviderBaseUrl,
  classifyHttpStatus,
  parseRetryAfterMs,
} from '@fallbackx/providers';

describe('assertSafeProviderBaseUrl (SSRF protection)', () => {
  it('accepts valid HTTPS provider base URLs and strips trailing slashes', () => {
    expect(assertSafeProviderBaseUrl('https://api.groq.com/openai/v1/')).toBe(
      'https://api.groq.com/openai/v1',
    );
  });

  it('rejects insecure HTTP, embedded credentials, loopback, private IPs, and metadata hosts', () => {
    const blockedUrls = [
      'http://api.groq.com/openai/v1',
      'https://user:pass@api.groq.com/openai/v1',
      'https://localhost:8080/v1',
      'https://127.0.0.1/v1',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/v1',
      'https://172.16.0.1/v1',
      'https://192.168.1.10/v1',
      'https://[::1]/v1',
      'https://metadata.google.internal/computeMetadata/v1',
    ];

    for (const url of blockedUrls) {
      expect(() => assertSafeProviderBaseUrl(url)).toThrow();
    }
  });

  it('enforces explicit host allowlist when provided', () => {
    expect(() =>
      assertSafeProviderBaseUrl('https://evil.example.com/v1', {
        allowedHosts: ['api.groq.com'],
      }),
    ).toThrowError(/allowlist/);
  });
});

describe('error classification and Retry-After parsing', () => {
  it('marks permanent client errors non-retryable and transient errors retryable', () => {
    expect(classifyHttpStatus(400)).toMatchObject({
      category: ProviderErrorCategory.INVALID_REQUEST,
      retryable: false,
    });
    expect(classifyHttpStatus(401)).toMatchObject({
      category: ProviderErrorCategory.AUTHENTICATION,
      retryable: false,
    });
    expect(classifyHttpStatus(404)).toMatchObject({
      category: ProviderErrorCategory.MODEL_NOT_FOUND,
      retryable: false,
    });
    expect(classifyHttpStatus(429)).toMatchObject({
      category: ProviderErrorCategory.RATE_LIMIT,
      retryable: true,
    });
    expect(classifyHttpStatus(503)).toMatchObject({
      category: ProviderErrorCategory.UNAVAILABLE,
      retryable: true,
    });
  });

  it('parses Retry-After integer seconds and caps excessive values', () => {
    expect(parseRetryAfterMs('3')).toBe(3000);
    expect(parseRetryAfterMs('999')).toBe(120_000);
    expect(parseRetryAfterMs('not-a-date')).toBeUndefined();
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});

describe('GroqProvider adapter', () => {
  it('transforms requests and normalizes OpenAI-compatible responses', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      const headers = new Headers(init?.headers);
      capturedAuth = headers.get('authorization') ?? '';
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;

      return new Response(
        JSON.stringify({
          id: 'chatcmpl_123',
          created: 1735000000,
          model: 'llama-3.3-70b-versatile',
          choices: [
            {
              index: 0,
              message: {role: 'assistant', content: 'Hello from Groq'},
              finish_reason: 'stop',
            },
          ],
          usage: {prompt_tokens: 12, completion_tokens: 5, total_tokens: 17},
        }),
        {status: 200, headers: {'content-type': 'application/json'}},
      );
    };

    const provider = new GroqProvider({apiKey: 'gsk_test_key', fetchFn: mockFetch});
    const result = await provider.chatCompletion(
      {
        model: 'llama-3.3-70b-versatile',
        messages: [{role: 'user', content: 'Say hi'}],
        temperature: 0.4,
        maxTokens: 128,
        topP: 0.9,
      },
      {requestId: 'req_1'},
    );

    expect(capturedUrl).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(capturedAuth).toBe('Bearer gsk_test_key');
    expect(capturedBody.max_tokens).toBe(128);
    expect(capturedBody.top_p).toBe(0.9);
    expect(capturedBody.stream).toBe(false);

    expect(result.provider).toBe('groq');
    expect(result.choices[0]?.message.content).toBe('Hello from Groq');
    expect(result.choices[0]?.finishReason).toBe('stop');
    expect(result.usage).toEqual({promptTokens: 12, completionTokens: 5, totalTokens: 17});
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('classifies 429 rate limits with retryAfterMs and 400 invalid requests as non-retryable', async () => {
    const rateLimited = new GroqProvider({
      apiKey: 'gsk_test_key',
      fetchFn: async () =>
        new Response(JSON.stringify({error: {message: 'Rate limit reached'}}), {
          status: 429,
          headers: {'retry-after': '4'},
        }),
    });

    try {
      await rateLimited.chatCompletion({
        model: 'llama-3.1-8b-instant',
        messages: [{role: 'user', content: 'hi'}],
      });
      throw new Error('Expected ProviderError');
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderError);
      const providerErr = error as ProviderError;
      expect(providerErr.category).toBe(ProviderErrorCategory.RATE_LIMIT);
      expect(providerErr.retryable).toBe(true);
      expect(providerErr.retryAfterMs).toBe(4000);
    }

    const invalidReq = new GroqProvider({
      apiKey: 'gsk_test_key',
      fetchFn: async () =>
        new Response(JSON.stringify({error: {message: 'Bad parameter'}}), {status: 400}),
    });

    await expect(
      invalidReq.chatCompletion({
        model: 'llama-3.1-8b-instant',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.INVALID_REQUEST,
      retryable: false,
      statusCode: 400,
    });
  });

  it('handles timeouts and missing API key cleanly', async () => {
    const unconfigured = new GroqProvider();
    await expect(
      unconfigured.chatCompletion({
        model: 'llama-3.1-8b-instant',
        messages: [{role: 'user', content: 'hi'}],
      }),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.UNCONFIGURED,
      statusCode: 503,
    });

    expect((await unconfigured.healthCheck(500)).status).toBe('unconfigured');

    const slowProvider = new GroqProvider({
      apiKey: 'gsk_test_key',
      fetchFn: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('aborted'));
          });
        }),
    });

    await expect(
      slowProvider.chatCompletion(
        {model: 'llama-3.1-8b-instant', messages: [{role: 'user', content: 'hi'}]},
        {timeoutMs: 30},
      ),
    ).rejects.toMatchObject({
      category: ProviderErrorCategory.TIMEOUT,
      retryable: true,
      statusCode: 504,
    });
  });

  it('parses SSE chunks in streamCompletion and reports health check status', async () => {
    const ssePayload = [
      'data: {"id":"c1","created":1735000001,"model":"llama-3.1-8b-instant","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi "},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","created":1735000001,"model":"llama-3.1-8b-instant","choices":[{"index":0,"delta":{"content":"there!"},"finish_reason":"stop"}],"x_groq":{"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const provider = new GroqProvider({
      apiKey: 'gsk_test_key',
      fetchFn: async (input) => {
        if (String(input).endsWith('/models')) {
          return new Response('{}', {status: 200});
        }
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(ssePayload));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {'content-type': 'text/event-stream'},
        });
      },
    });

    expect((await provider.healthCheck(500)).status).toBe('up');

    const chunks = [];
    for await (const chunk of provider.streamCompletion({
      model: 'llama-3.1-8b-instant',
      messages: [{role: 'user', content: 'hi'}],
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.choices[0]?.delta.content).toBe('Hi ');
    expect(chunks[1]?.choices[0]?.delta.content).toBe('there!');
    expect(chunks[1]?.choices[0]?.finishReason).toBe('stop');
    expect(chunks[1]?.usage?.totalTokens).toBe(6);
  });
});
