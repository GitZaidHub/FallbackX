import {eq} from 'drizzle-orm';
import type {CreateUserInput, UserRepository, UserRecord} from '@fallbackx/core';
import {GatewayError, GatewayErrorCode} from '@fallbackx/shared';
import type {FallbackXDatabase} from '../drizzle';
import {users} from '../schema';
import {isPgUniqueViolation} from './pg-errors';

export class DrizzleUserRepository implements UserRepository {
  constructor(private readonly db: FallbackXDatabase) {}

  async findByEmail(email: string): Promise<UserRecord | null> {
    const rows = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    return rows[0] ?? null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    const rows = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0] ?? null;
  }

  async create(input: CreateUserInput): Promise<UserRecord> {
    try {
      const [created] = await this.db
        .insert(users)
        .values({
          email: input.email,
          name: input.name,
          passwordHash: input.passwordHash,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create user record');
      }
      return created;
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        throw new GatewayError(
          'An account with this email already exists',
          GatewayErrorCode.CONFLICT,
          409,
          true,
        );
      }
      throw error;
    }
  }
}
