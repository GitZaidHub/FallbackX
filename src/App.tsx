import {FolderTree, Server, ShieldCheck, Layers} from 'lucide-react';

const MODULES = [
  {path: 'apps/gateway', role: 'Fastify HTTP server, health endpoints, graceful shutdown', phase: 'Phase 1'},
  {path: 'packages/shared', role: 'Health contracts, error classes, timeout helper, Pino redaction', phase: 'Phase 1'},
  {path: 'packages/config', role: 'Zod environment validation and production CORS invariants', phase: 'Phase 1'},
  {path: 'packages/database', role: 'PostgreSQL pool, Drizzle schema/migrations, repositories', phase: 'Phases 1–2'},
  {path: 'packages/cache', role: 'Redis client wrapper (fail-fast) and PING probe', phase: 'Phase 1'},
  {path: 'packages/core', role: 'Auth, RBAC, projects, API keys, routing & LLMOrchestrator', phase: 'Phases 2 & 5'},
  {path: 'packages/providers', role: 'LLMProvider interface, SSRF guard, Groq & Gemini adapters', phase: 'Phases 3–4'},
  {path: 'packages/rate-limiter', role: 'Distributed Redis Lua rate limiters', phase: 'Phase 7'},
  {path: 'packages/usage', role: 'Token quotas, budgets, and versioned cost calculation', phase: 'Phase 8'},
  {path: 'apps/worker', role: 'BullMQ asynchronous usage and cleanup worker', phase: 'Phases 8 & 12'},
  {path: 'apps/dashboard', role: 'Next.js operator console', phase: 'Phase 11'},
];

const ENDPOINTS = [
  {method: 'GET', path: '/v1/health/live', description: 'Process liveness check (no external dependency calls)'},
  {method: 'GET', path: '/v1/health/ready', description: 'Concurrent PostgreSQL & Redis readiness probe (200 / 503)'},
  {method: 'GET', path: '/v1/health', description: 'Aggregated health report (ok, degraded, or unavailable)'},
  {method: 'POST', path: '/v1/auth/register', description: 'Register user with Argon2id password hash and JWT'},
  {method: 'POST', path: '/v1/auth/login', description: 'Authenticate user and issue HS256 Bearer token'},
  {method: 'GET', path: '/v1/auth/me', description: 'Return current authenticated user profile (JWT)'},
  {method: 'GET', path: '/v1/auth/api-key/verify', description: 'Validate API key prefix, revocation, expiry, and scopes'},
  {method: 'CRUD', path: '/v1/projects', description: 'Tenant-isolated projects with owner/admin/member/viewer RBAC'},
  {method: 'CRUD', path: '/v1/projects/:projectId/api-keys', description: 'Single-reveal HMAC-SHA256 API keys and revocation'},
  {method: 'GET', path: '/v1/projects/:projectId/audit-logs', description: 'Tenant-scoped security audit trail (owner/admin)'},
  {method: 'GET', path: '/v1/models', description: 'OpenAI-compatible model catalog (models:read scope)'},
  {method: 'GET/PUT', path: '/v1/projects/:projectId/routing-policy', description: 'Per-tenant fallback chains with RBAC & version tracking'},
  {method: 'POST', path: '/v1/chat/completions', description: 'Orchestrated completion with automatic Groq ↔ Gemini failover'},
];

export default function App() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-slate-500">
              Infrastructure Monorepo
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">
              FallbackX
            </h1>
          </div>
          <span className="border border-slate-300 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
            Phase 5 Complete
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-8 px-6 py-8">
        <section className="grid gap-4 md:grid-cols-3">
          <div className="border border-slate-200 bg-white p-5">
            <Server className="h-4 w-4 text-slate-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">Fastify Gateway</h2>
            <p className="mt-1 text-sm text-slate-600">
              Dependency-injected HTTP layer with request ID validation, CORS allowlisting, body limits, and graceful shutdown.
            </p>
          </div>
          <div className="border border-slate-200 bg-white p-5">
            <Layers className="h-4 w-4 text-slate-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">PostgreSQL &amp; Redis</h2>
            <p className="mt-1 text-sm text-slate-600">
              Docker Compose definitions with pgcrypto initialization, Redis noeviction config, and timeout-bounded probes.
            </p>
          </div>
          <div className="border border-slate-200 bg-white p-5">
            <ShieldCheck className="h-4 w-4 text-slate-600" />
            <h2 className="mt-3 text-sm font-semibold text-slate-900">Secret Redaction</h2>
            <p className="mt-1 text-sm text-slate-600">
              Pino log redaction paths, Zod validation without echoing values, and credential scrubbing in error messages.
            </p>
          </div>
        </section>

        <section className="border border-slate-200 bg-white">
          <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3">
            <FolderTree className="h-4 w-4 text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-900">Monorepo Module Boundaries</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Module</th>
                  <th className="px-5 py-2.5 font-medium">Responsibility</th>
                  <th className="px-5 py-2.5 font-medium">Milestone</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {MODULES.map((mod) => (
                  <tr key={mod.path}>
                    <td className="px-5 py-2.5 font-mono text-xs text-slate-800">{mod.path}</td>
                    <td className="px-5 py-2.5 text-slate-600">{mod.role}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-500">{mod.phase}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Implemented Endpoints (Phases 1–5)</h2>
          </div>
          <div className="divide-y divide-slate-100">
            {ENDPOINTS.map((endpoint) => (
              <div key={endpoint.path} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <span className="bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                    {endpoint.method}
                  </span>
                  <code className="font-mono text-sm text-slate-900">{endpoint.path}</code>
                </div>
                <span className="text-sm text-slate-600">{endpoint.description}</span>
              </div>
            ))}
          </div>
        </section>

        <footer className="border border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          Next milestone: <strong>Phase 6</strong> (Distributed Redis circuit breaker and retry engine with exponential backoff + jitter). Waiting for approval.
        </footer>
      </main>
    </div>
  );
}
