# FallbackX — Project Status

Last Updated: 2026-12-24
Current Milestone: **Phase 5 Complete — Awaiting Approval for Phase 6** (3 phases to backend MVP)

## Phase Progress

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Project scaffolding, Fastify, TypeScript, PostgreSQL, Redis, health checks | Completed (live DB/Redis check pending env sync in sandbox) |
| 2 | Authentication, projects, Drizzle ORM schema, RBAC, API key management, audit logging | Completed (tested with deterministic in-memory repos; live PG migration pending env sync) |
| 3 | Common `LLMProvider` interface, error taxonomy, SSRF guard, Groq adapter, `/v1/models` & `/v1/chat/completions` | Completed (tested with mocked `fetch`; live Groq call pending `GROQ_API_KEY`) |
| 4 | Google Gemini integration (`@google/genai` Interactions API) and cross-provider response normalization | Completed (tested with mocked client; ready to run live with `GEMINI_API_KEY`) |
| 5 | Routing engine, configurable fallback chains, capability compatibility checks, `LLMOrchestrator` | Completed (tested with mocked providers; live PG `routing_policies` migration pending env sync) |
| 6 | Circuit breaker and retry mechanism | Pending *(MVP)* |
| 7 | Distributed Redis rate limiting | Pending *(MVP)* |
| 8 | Token quotas, budgets, and usage tracking | Pending *(MVP)* |
| 9 | OpenAI and Anthropic integrations | Pending |
| 10 | Streaming and caching | Pending |
| 11 | Dashboard and analytics | Pending |
| 12 | Observability, integration testing, and load testing | Pending |
| 13 | Docker deployment, CI/CD, and documentation | Pending |

## Phase 5 Summary

Implemented:
- Drizzle ORM `routing_policies` table (`packages/database/src/schema.ts`), SQL migration (`packages/database/drizzle/0001_phase5_routing_policies.sql`), and atomic version-incrementing `DrizzleRoutingPolicyRepository`.
- RBAC permissions (`ROUTING_READ` for all members; `ROUTING_UPDATE` for `owner`/`admin` only) and `RoutingPolicyService` with target/provider/model/duplicate validation, default Groq → Gemini fallback policy (`version: 0`), and `routing_policy.updated` audit logging.
- Model capability and context-window compatibility checker (`packages/core/src/routing/compatibility.ts`).
- `LLMOrchestrator` (`packages/core/src/routing/orchestrator.ts`) supporting explicit model routing and `model: "auto"`, failover on `429`/`503`/`504`/timeout/network/unconfigured errors, fail-fast on permanent `400`/`401`/`403`/`404` errors, `maxFallbackAttempts` bounds, and `AllProvidersFailedError` attempt traces.
- Fastify endpoints: `GET /v1/projects/:projectId/routing-policy` and `PUT /v1/projects/:projectId/routing-policy`, plus orchestrated `POST /v1/chat/completions` emitting `x-fallbackx-provider`, `x-fallbackx-model`, `x-fallbackx-latency-ms`, `x-fallbackx-fallback-used`, `x-fallbackx-attempts`, and `x-fallbackx-policy-version` headers.

## Known Limitations

- Retry-with-backoff/jitter and shared Redis circuit breakers are not active yet (next: Phase 6).
- Live Neon PostgreSQL migrations (`0000_phase2_auth.sql`, `0001_phase5_routing_policies.sql`) and Upstash Redis checks require those Secrets to be exposed to the terminal runner.
