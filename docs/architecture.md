# FallbackX Architecture & Module Boundaries (Phase 1)

## Monorepo Layout

```text
apps/
  gateway/        Fastify HTTP gateway (API ingress, health checks, future /v1/* routes)
  dashboard/      Next.js management UI (planned Phase 11)
  worker/         BullMQ background worker (planned Phases 8 & 12)

packages/
  shared/         Framework-agnostic contracts, error classes, redaction, timeout helpers
  config/         Zod-validated environment loading and invariants
  database/       PostgreSQL connection pool, health probe (future Drizzle schema/migrations)
  cache/          Redis connection client, health probe (future exact-match response cache)
  core/           Auth, orchestrator, routing, retry/fallback, circuit breaker (Phases 2–6)
  providers/      Groq, Gemini, OpenAI, Anthropic adapters (Phases 3, 4, 9)
  rate-limiter/   Distributed Redis Lua rate limiters (Phase 7)
  usage/          Quotas, budgets, versioned pricing, cost calculation (Phase 8)

tests/
  unit/           Deterministic pure unit tests
  integration/    Fastify inject & future live Redis/PostgreSQL tests
  load/           k6 load test scripts (planned Phase 12)
  failure-scenarios/  Fault-injection & outage behavior tests (planned Phase 12)

docker/
  postgres/       PostgreSQL init scripts
  redis/          Redis runtime configuration
docs/             Architecture notes and operational runbooks
scripts/          Developer verification and maintenance CLI scripts
```

## Module Dependency Rules

- `shared` has zero internal workspace dependencies.
- `config` depends only on runtime validation (`zod`).
- `database` and `cache` depend on `shared` (never on `gateway` or `core`).
- `gateway` composes `config`, `shared`, `database`, and `cache` via explicit dependency injection so routes remain testable without live sockets.
- Domain modules (`core`, `providers`, `rate-limiter`, `usage`) remain isolated from Fastify HTTP transport types.

## Key Design Decisions (Phase 1)

1. **Separate liveness vs readiness**: `/v1/health/live` never touches PostgreSQL or Redis so orchestrators avoid restart loops during transient dependency outages. `/v1/health` and `/v1/health/ready` execute dependency probes concurrently and return HTTP `503` when any dependency is down (`degraded` or `unavailable`).
2. **Fail-fast Redis client**: `enableOfflineQueue: false` prevents unbounded in-memory command queuing when Redis is unreachable.
3. **Redis `noeviction` policy**: Configured in `docker/redis/redis.conf` so rate-limit counters, circuit breaker states, and future BullMQ jobs are never silently evicted under memory pressure.
4. **Secret safety by default**: `loadConfig` reports field names/messages without echoing raw secret values; Pino redaction strips auth headers, API keys, passwords, and connection strings; `sanitizeErrorMessage` masks credentials inside connection error strings.
5. **Request ID sanitization**: Incoming `x-request-id` headers are accepted only if they match `/^[A-Za-z0-9._-]{1,128}$/`; otherwise a fresh UUID is generated.

## Environment Variables (Phase 1)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | No | `development` | Runtime mode (`development` / `test` / `production`) |
| `LOG_LEVEL` | No | `info` | Pino structured log level |
| `GATEWAY_HOST` | No | `0.0.0.0` | Fastify bind address |
| `GATEWAY_PORT` | No | `4000` | Fastify listen port |
| `REQUEST_BODY_LIMIT_BYTES` | No | `1048576` | Max HTTP body size (1 MiB) |
| `CORS_ALLOWED_ORIGINS` | No | `http://localhost:3000` | Comma-separated origin allowlist (`*` forbidden in production) |
| `HEALTHCHECK_TIMEOUT_MS` | No | `2000` | Per-dependency probe timeout |
| `SHUTDOWN_TIMEOUT_MS` | No | `10000` | Forced exit deadline during shutdown |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection URL (`postgres://` or `postgresql://`) |
| `DATABASE_POOL_MAX` | No | `10` | Max pooled PostgreSQL connections |
| `DATABASE_CONNECT_TIMEOUT_MS` | No | `3000` | PostgreSQL connect timeout |
| `REDIS_URL` | **Yes** | — | Redis connection URL (`redis://` or `rediss://`) |
| `REDIS_CONNECT_TIMEOUT_MS` | No | `3000` | Redis connect timeout |

## Running Locally

```bash
cp .env.example .env
pnpm infra:up        # Starts PostgreSQL 16 and Redis 7 via Docker Compose
pnpm infra:verify    # Confirms live SELECT 1 and Redis PING connectivity
pnpm gateway:dev     # Starts Fastify gateway on port 4000
pnpm typecheck:backend
pnpm test
```
