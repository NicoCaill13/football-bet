import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import {
  createTestClient,
  requireTestDatabaseUrl,
  truncateAll,
} from './engine-test-db';
import { GitSandbox } from './git-sandbox';
import { runCli } from './run-cli';

const SQL = readFileSync(
  join(__dirname, '../../docker/engine-db/roles/engine-app.sql'),
  'utf8',
);

/** Same database, every session switched to the restricted role (no password needed). */
function restrictedUrl(): string {
  const url = new URL(requireTestDatabaseUrl());
  url.searchParams.set('options', '-c role=engine_app');
  return url.toString().replace(/\+/g, '%20');
}

describe('restricted engine role (integration)', () => {
  let owner: PrismaClient;
  let app: PrismaClient;
  const sandbox = new GitSandbox();

  beforeAll(async () => {
    owner = createTestClient();
    await truncateAll(owner);
    // Applied twice: the script must be idempotent.
    for (const statement of [...SQL.split(/;\n(?=\n|REVOKE|GRANT|--|ALTER)/)]) {
      await owner.$executeRawUnsafe(statement);
      await owner.$executeRawUnsafe(statement);
    }
    app = new PrismaClient({ datasourceUrl: restrictedUrl() });
  });

  afterAll(async () => {
    sandbox.remove();
    await app.$disconnect();
    await truncateAll(owner);
    await owner.$disconnect();
  });

  it('runs as a role that is not a superuser', async () => {
    const [row] = await app.$queryRaw<{ role: string; super: boolean }[]>`
      SELECT current_user::text AS "role", rolsuper AS "super"
      FROM pg_roles WHERE rolname = current_user`;
    expect(row).toEqual({ role: 'engine_app', super: false });
  });

  it('is enough to sync, publish and report', () => {
    const env = { ENGINE_DATABASE_URL: restrictedUrl() };
    const sync = runCli('sync-fixtures', [], {
      preload: join(__dirname, 'fake-football-data-org.ts'),
      env: { ...env, FOOTBALL_DATA_ORG_API_KEY: 'synthetic-key' },
    });
    expect([sync.code, sync.stderr]).toEqual([0, '']);
    const predict = runCli('predict-upcoming', [], { cwd: sandbox.dir, env });
    expect([predict.code, predict.stderr]).toEqual([0, '']);
    expect(runCli('report', [], { env }).code).toBe(0);
  }, 60_000);

  it.each([
    [
      'disable a trigger',
      'ALTER TABLE "Prediction" DISABLE TRIGGER ALL',
      'must be owner',
    ],
    ['truncate', 'TRUNCATE "Prediction" CASCADE', 'permission denied'],
    ['skip triggers', 'SET session_replication_role = replica', 'denied'],
    ['delete a match', 'DELETE FROM "Match"', 'permission denied'],
    ['create a table', 'CREATE TABLE "x" (id int)', 'permission denied'],
    [
      'edit the migration history',
      'UPDATE "_prisma_migrations" SET checksum = checksum',
      'permission denied',
    ],
  ])('cannot %s', async (_label, statement, message) => {
    await expect(app.$executeRawUnsafe(statement)).rejects.toThrow(message);
  });
});
