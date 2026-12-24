# FallbackX — Project Status

Last Updated: 2026-12-24
Current Milestone: **Phase 3 Complete — Awaiting Approval for Phase 4**

## Phase Progress

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Project scaffolding, Fastify, TypeScript, PostgreSQL, Redis, health checks | Completed (live DB/Redis check pending env sync in sandbox) |
| 2 | Authentication, projects, Drizzle ORM schema, RBAC, API key management, audit logging | Completed (tested with deterministic in-memory repos; live PG migration pending env sync) |
| 3 | Common `LLMProvider` interface, error taxonomy, SSRF guard, Groq adapter, `/v1/models` & `/v1/chat/completions` | Completed (tested with mocked `fetch`; live Groq call pending `GROQ_API_KEY`) |
| 4 | Gemini integration and response normalization | Pending |
| 5 | Routing engine and automatic fallback | Pending |
| 6 | Circuit breaker and retry mechanism | Pending |
| 7 | Distributed Redis rate limiting | Pending |
| 8 | Token quotas, budgets, and usage tracking | Pending |
| 9 | OpenAI and Anthropic integrations | Pending |
| 10 | Streaming and caching | Pending |
| 11 | Dashboard and analytics | Pending |
| 12 | Observability, integration testing, and load testing | Pending |
| 13 | Docker deployment, CI/CD, and documentation | Pending |

## Phase 3 Summary

Implemented:
- `@fallbackx/providers`:
  - Common `LLMProvider` interface, normalized OpenAI-compatible request/response/chunk types, `ModelDescriptor` capabilities, and `ProviderHealthResult`.
  - Error classification taxonomy (`ProviderError`, `ProviderErrorCategory`, `classifyHttpStatus`, `parseRetryAfterMs`) marking permanent client errors (`400`, `401`, `403`, `404`, `422`) non-retryable and transient errors (`429`, `408`, `500`, `502`, `503`, `504`, `529`) retryable.
  - SSRF validation guard (`assertSafeProviderBaseUrl`) for configurable provider endpoints (HTTPS enforced by default, blocks embedded credentials, loopback, private IPv4/IPv6 ranges, and cloud metadata hosts).
  - `GroqProvider` adapter supporting `chatCompletion()`, `streamCompletion()` SSE parser, `healthCheck()`, timeouts with `AbortController`, secret scrubbing, and `Retry-After` parsing.
  - `ProviderRegistry` for adapter registration, model listing, and model-to-provider lookup.
- Gateway routes (`apps/gateway/src/routes/completions.ts`):
  - `GET /v1/models` (requires API key with `models:read` scope).
  - `POST /v1/chat/completions` (requires API key with `llm:invoke` scope, Zod validation, explicit `400` rejection for `stream=true` until Phase 10, `Retry-After` header forwarding on `429`, `x-fallbackx-provider` and `x-fallbackx-latency-ms` response headers).
- Extended config (`GROQ_API_KEY`, `GROQ_BASE_URL`, `GROQ_TIMEOUT_MS`) and Pino secret/prompt redaction (`GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `messages`).

## Known Limitations

- Gateway-level SSE streaming (`stream: true`) is intentionally disabled until Phase 10; the Groq adapter's `streamCompletion()` generator is implemented and unit-tested.
- Live Groq API calls require `GROQ_API_KEY` in the runtime environment.
- Neon PostgreSQL and Upstash Redis secrets are not yet exposed to the sandbox terminal runner for live `infra:verify` / `db:migrate` execution.
