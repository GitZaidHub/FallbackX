import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import {
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyDummyPassword,
  verifyPassword,
  type JwtConfig,
} from '../crypto';
import type {AuditLogRepository, UserRepository} from '../repositories';
import {
  toPublicUser,
  type AuthenticatedUser,
  type PublicUser,
  type RequestContext,
} from '../types';

export interface AuthServiceDependencies {
  userRepository: UserRepository;
  auditLogRepository: AuditLogRepository;
  jwt: JwtConfig;
}

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResult {
  user: PublicUser;
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export class AuthService {
  private readonly users: UserRepository;
  private readonly auditLogs: AuditLogRepository;
  private readonly jwtConfig: JwtConfig;

  constructor(deps: AuthServiceDependencies) {
    this.users = deps.userRepository;
    this.auditLogs = deps.auditLogRepository;
    this.jwtConfig = deps.jwt;
  }

  async register(input: RegisterInput, ctx: RequestContext = {}): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    const existing = await this.users.findByEmail(email);

    if (existing) {
      throw new GatewayError(
        'An account with this email already exists',
        GatewayErrorCode.CONFLICT,
        409,
        true,
      );
    }

    const passwordHash = await hashPassword(input.password);
    const user = await this.users.create({
      email,
      name: input.name.trim(),
      passwordHash,
    });

    await this.auditLogs.record({
      actorUserId: user.id,
      action: 'user.registered',
      resourceType: 'user',
      resourceId: user.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {email: user.email},
    });

    const accessToken = signAccessToken(
      {sub: user.id, email: user.email, name: user.name},
      this.jwtConfig,
    );

    return {
      user: toPublicUser(user),
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.jwtConfig.expiresIn,
    };
  }

  async login(input: LoginInput, ctx: RequestContext = {}): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    const user = await this.users.findByEmail(email);

    if (!user) {
      await verifyDummyPassword(input.password);
      throw new GatewayError(
        'Invalid email or password',
        GatewayErrorCode.UNAUTHORIZED,
        401,
        true,
      );
    }

    const validPassword = await verifyPassword(user.passwordHash, input.password);
    if (!validPassword || !user.isActive) {
      throw new GatewayError(
        'Invalid email or password',
        GatewayErrorCode.UNAUTHORIZED,
        401,
        true,
      );
    }

    await this.auditLogs.record({
      actorUserId: user.id,
      action: 'user.logged_in',
      resourceType: 'user',
      resourceId: user.id,
      requestId: ctx.requestId ?? null,
      ipAddress: ctx.ipAddress ?? null,
      metadata: {},
    });

    const accessToken = signAccessToken(
      {sub: user.id, email: user.email, name: user.name},
      this.jwtConfig,
    );

    return {
      user: toPublicUser(user),
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.jwtConfig.expiresIn,
    };
  }

  async getProfile(userId: string): Promise<PublicUser> {
    const user = await this.users.findById(userId);
    if (!user || !user.isActive) {
      throw new GatewayError('User not found', GatewayErrorCode.UNAUTHORIZED, 401, true);
    }
    return toPublicUser(user);
  }

  async authenticateToken(token: string): Promise<AuthenticatedUser> {
    const claims = verifyAccessToken(token, this.jwtConfig);
    const user = await this.users.findById(claims.sub);

    if (!user || !user.isActive) {
      throw new GatewayError(
        'Authentication account is inactive or no longer exists',
        GatewayErrorCode.UNAUTHORIZED,
        401,
        true,
      );
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
    };
  }
}
