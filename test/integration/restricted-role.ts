import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { requireTestDatabaseUrl } from './engine-test-db';

const SQL = readFileSync(
  join(__dirname, '../../docker/engine-db/roles/engine-app.sql'),
  'utf8',
);

/** Applied twice: the script must be idempotent. */
export async function applyRestrictedRole(owner: PrismaClient): Promise<void> {
  for (const statement of SQL.split(/;\n(?=\n|REVOKE|GRANT|--|ALTER)/)) {
    await owner.$executeRawUnsafe(statement);
    await owner.$executeRawUnsafe(statement);
  }
}

/** Same database, every session switched to the restricted role (no password needed). */
export function restrictedUrl(): string {
  const url = new URL(requireTestDatabaseUrl());
  url.searchParams.set('options', '-c role=engine_app');
  return url.toString().replace(/\+/g, '%20');
}
