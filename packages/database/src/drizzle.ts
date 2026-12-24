import {drizzle, type NodePgDatabase} from 'drizzle-orm/node-postgres';
import type {Pool} from 'pg';
import * as schema from './schema';

export type FallbackXDatabase = NodePgDatabase<typeof schema>;

export function createDrizzleDatabase(pool: Pool): FallbackXDatabase {
  return drizzle(pool, {schema});
}
