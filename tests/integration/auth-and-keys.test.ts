import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import type {FastifyInstance} from 'fastify';
import {loadConfig} from '@fallbackx/config';
import {
  ApiKeyScope,
  ApiKeyService,
  AuthService,
  ProjectRole,
  ProjectService,
} from '@fallbackx/core';
import {buildGatewayApp} from '../../apps/gateway/src/app';
import {
  InMemoryApiKeyRepository,
  InMemoryAuditLogRepository,
  InMemoryProjectRepository,
  InMemoryUserRepository,
} from '../helpers/in-memory-repositories';

const TEST_JWT_SECRET = 'integration-test-jwt-secret-32-chars-min';
const TEST_PEPPER = 'integration-test-pepper-32-chars-minimum';

describe('Phase 2: Authentication, projects, RBAC, and API keys', () => {
  let app: FastifyInstance;
  let projectRepo: InMemoryProjectRepository;
  let apiKeyRepo: InMemoryApiKeyRepository;
  let auditRepo: InMemoryAuditLogRepository;
  let apiKeyService: ApiKeyService;

  beforeEach(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgresql://fallbackx:test_pw@localhost:5432/fallbackx_db',
      REDIS_URL: 'redis://:test_pw@localhost:6379',
      JWT_SECRET: TEST_JWT_SECRET,
      API_KEY_PEPPER: TEST_PEPPER,
    });

    const userRepo = new InMemoryUserRepository();
    projectRepo = new InMemoryProjectRepository();
    apiKeyRepo = new InMemoryApiKeyRepository();
    auditRepo = new InMemoryAuditLogRepository();

    const authService = new AuthService({
      userRepository: userRepo,
      auditLogRepository: auditRepo,
      jwt: {
        secret: config.auth.jwtSecret,
        expiresIn: config.auth.jwtExpiresIn,
        issuer: config.auth.jwtIssuer,
        audience: config.auth.jwtAudience,
      },
    });

    const projectService = new ProjectService({
      projectRepository: projectRepo,
      auditLogRepository: auditRepo,
    });

    apiKeyService = new ApiKeyService({
      apiKeyRepository: apiKeyRepo,
      projectRepository: projectRepo,
      auditLogRepository: auditRepo,
      projectService,
      apiKeyPepper: config.auth.apiKeyPepper,
    });

    app = await buildGatewayApp({
      config,
      probes: [],
      services: {authService, projectService, apiKeyService},
    });
  });

  afterEach(async () => {
    await app.close();
  });

  async function registerUser(email: string, name: string, password = 'StrongPassword123!') {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: {email, name, password},
    });
    return {statusCode: res.statusCode, headers: res.headers, body: res.json()};
  }

  it('registers, prevents duplicate emails, logs in, and omits passwordHash', async () => {
    const created = await registerUser('Alice@FallbackX.dev', 'Alice');
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.body.user.email).toBe('alice@fallbackx.dev');
    expect(created.body.user.passwordHash).toBeUndefined();
    expect(created.body.accessToken).toBeTypeOf('string');

    const duplicate = await registerUser('alice@fallbackx.dev', 'Alice Clone');
    expect(duplicate.statusCode).toBe(409);

    const badLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {email: 'alice@fallbackx.dev', password: 'WrongPassword!'},
    });
    expect(badLogin.statusCode).toBe(401);
    expect(badLogin.json().error.message).toBe('Invalid email or password');

    const missingLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {email: 'nobody@fallbackx.dev', password: 'WrongPassword!'},
    });
    expect(missingLogin.statusCode).toBe(401);
    expect(missingLogin.json().error.message).toBe('Invalid email or password');

    const goodLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {email: 'alice@fallbackx.dev', password: 'StrongPassword123!'},
    });
    expect(goodLogin.statusCode).toBe(200);
    const token = goodLogin.json().accessToken as string;

    const me = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      headers: {authorization: `Bearer ${token}`},
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('alice@fallbackx.dev');
    expect(me.json().user.passwordHash).toBeUndefined();

    const unauth = await app.inject({method: 'GET', url: '/v1/auth/me'});
    expect(unauth.statusCode).toBe(401);
  });

  it('enforces multi-tenant isolation and project-level RBAC permissions', async () => {
    const alice = await registerUser('alice@tenant.test', 'Alice');
    const bob = await registerUser('bob@tenant.test', 'Bob');
    const aliceHeaders = {authorization: `Bearer ${alice.body.accessToken}`};
    const bobHeaders = {authorization: `Bearer ${bob.body.accessToken}`};

    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: aliceHeaders,
      payload: {name: 'Production Gateway', description: 'Primary tenant project'},
    });
    expect(createRes.statusCode).toBe(201);
    const projectId = createRes.json().project.id as string;
    expect(createRes.json().project.slug).toBe('production-gateway');
    expect(createRes.json().project.role).toBe('owner');

    // Bob is not a member: project must appear as 404 (no tenant ID leak).
    const bobGet = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: bobHeaders,
    });
    expect(bobGet.statusCode).toBe(404);

    // Bob listing projects must never see Alice's project.
    const bobList = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: bobHeaders,
    });
    expect(bobList.statusCode).toBe(200);
    expect(bobList.json().projects).toHaveLength(0);

    // Grant Bob viewer access: can read project, cannot create API keys or read audit logs.
    projectRepo.addMember(projectId, bob.body.user.id, ProjectRole.VIEWER);

    const bobViewerGet = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}`,
      headers: bobHeaders,
    });
    expect(bobViewerGet.statusCode).toBe(200);
    expect(bobViewerGet.json().project.role).toBe('viewer');

    const bobCreateKey = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/api-keys`,
      headers: bobHeaders,
      payload: {name: 'Unauthorized Key'},
    });
    expect(bobCreateKey.statusCode).toBe(403);

    const bobAudit = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/audit-logs`,
      headers: bobHeaders,
    });
    expect(bobAudit.statusCode).toBe(403);

    // Alice (owner) can update project and read audit logs.
    const alicePatch = await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${projectId}`,
      headers: aliceHeaders,
      payload: {name: 'Production Gateway v2'},
    });
    expect(alicePatch.statusCode).toBe(200);
    expect(alicePatch.json().project.name).toBe('Production Gateway v2');
  });

  it('handles full API key lifecycle: single reveal, valid, invalid, expired, revoked, and audit safety', async () => {
    const owner = await registerUser('owner@keys.test', 'Owner');
    const intruder = await registerUser('intruder@keys.test', 'Intruder');
    const ownerHeaders = {authorization: `Bearer ${owner.body.accessToken}`};
    const intruderHeaders = {authorization: `Bearer ${intruder.body.accessToken}`};

    const projectRes = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      headers: ownerHeaders,
      payload: {name: 'Key Vault'},
    });
    const projectId = projectRes.json().project.id as string;

    // Past expiration rejected at creation.
    const pastKey = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/api-keys`,
      headers: ownerHeaders,
      payload: {
        name: 'Expired Immediately',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    expect(pastKey.statusCode).toBe(400);

    // Create valid API key with future expiration.
    const futureExpiry = new Date(Date.now() + 3600_000).toISOString();
    const keyRes = await app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/api-keys`,
      headers: ownerHeaders,
      payload: {
        name: 'CI Runner',
        scopes: [ApiKeyScope.LLM_INVOKE, ApiKeyScope.MODELS_READ],
        expiresAt: futureExpiry,
      },
    });
    expect(keyRes.statusCode).toBe(201);
    expect(keyRes.headers['cache-control']).toBe('no-store');
    const secretKey = keyRes.json().secretKey as string;
    const keyId = keyRes.json().apiKey.id as string;
    expect(secretKey).toMatch(/^fx_live_/);
    expect(keyRes.json().apiKey.keyHash).toBeUndefined();

    // Listing keys must never return plaintext secretKey or keyHash.
    const listRes = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/api-keys`,
      headers: ownerHeaders,
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain(secretKey);
    expect(listRes.json().apiKeys[0].keyHash).toBeUndefined();

    // Verify valid key via x-api-key AND Bearer header.
    const verifyHeader = await app.inject({
      method: 'GET',
      url: '/v1/auth/api-key/verify',
      headers: {'x-api-key': secretKey},
    });
    expect(verifyHeader.statusCode).toBe(200);
    expect(verifyHeader.json().apiKey.projectId).toBe(projectId);

    const verifyBearer = await app.inject({
      method: 'GET',
      url: '/v1/auth/api-key/verify',
      headers: {authorization: `Bearer ${secretKey}`},
    });
    expect(verifyBearer.statusCode).toBe(200);

    // Invalid key rejected.
    const verifyInvalid = await app.inject({
      method: 'GET',
      url: '/v1/auth/api-key/verify',
      headers: {'x-api-key': 'fx_live_00000000_invalid_secret_padding_000000000000'},
    });
    expect(verifyInvalid.statusCode).toBe(401);
    expect(verifyInvalid.json().error.code).toBe('API_KEY_INVALID');

    // Missing scope rejected with 403.
    await expect(
      apiKeyService.authenticateApiKey(secretKey, ApiKeyScope.USAGE_READ),
    ).rejects.toThrowError(/scope/i);

    // Cross-tenant revocation blocked.
    const crossRevoke = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}/api-keys/${keyId}`,
      headers: intruderHeaders,
    });
    expect(crossRevoke.statusCode).toBe(404);

    // Force expiry and verify API_KEY_EXPIRED.
    apiKeyRepo.forceExpiresAt(keyId, new Date(Date.now() - 1000));
    const verifyExpired = await app.inject({
      method: 'GET',
      url: '/v1/auth/api-key/verify',
      headers: {'x-api-key': secretKey},
    });
    expect(verifyExpired.statusCode).toBe(401);
    expect(verifyExpired.json().error.code).toBe('API_KEY_EXPIRED');

    // Revoke key and verify API_KEY_REVOKED.
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${projectId}/api-keys/${keyId}`,
      headers: ownerHeaders,
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().apiKey.revokedAt).not.toBeNull();

    const verifyRevoked = await app.inject({
      method: 'GET',
      url: '/v1/auth/api-key/verify',
      headers: {'x-api-key': secretKey},
    });
    expect(verifyRevoked.statusCode).toBe(401);
    expect(verifyRevoked.json().error.code).toBe('API_KEY_REVOKED');

    // Ensure audit logs recorded events without ever storing plaintext secrets or passwords.
    const auditRes = await app.inject({
      method: 'GET',
      url: `/v1/projects/${projectId}/audit-logs`,
      headers: ownerHeaders,
    });
    expect(auditRes.statusCode).toBe(200);
    const actions = auditRes.json().auditLogs.map((log: {action: string}) => log.action);
    expect(actions).toContain('project.created');
    expect(actions).toContain('api_key.created');
    expect(actions).toContain('api_key.revoked');

    const serializedAudit = JSON.stringify(auditRepo.entries);
    expect(serializedAudit).not.toContain(secretKey);
    expect(serializedAudit).not.toContain('StrongPassword123!');
  });
});
