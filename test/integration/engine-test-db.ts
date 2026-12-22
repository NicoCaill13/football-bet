import { PrismaClient } from '.prisma/engine-client';

/**
 * Returns the integration test database URL. Fails loudly when missing, and refuses any database
 * whose name does not end with "_test", so tests can never truncate the development database.
 * The URL itself is never included in error messages.
 */
export function requireTestDatabaseUrl(): string {
  const raw = process.env.ENGINE_TEST_DATABASE_URL;
  if (!raw) {
    throw new Error(
      'ENGINE_TEST_DATABASE_URL is required for engine integration tests.',
    );
  }
  const databaseName = new URL(raw).pathname.replace(/^\//, '');
  if (!databaseName.endsWith('_test')) {
    throw new Error(
      'ENGINE_TEST_DATABASE_URL must target a database whose name ends with "_test".',
    );
  }
  return raw;
}

export function createTestClient(): PrismaClient {
  return new PrismaClient({ datasourceUrl: requireTestDatabaseUrl() });
}

/** TRUNCATE bypasses the row-level immutability triggers by design (test database only). */
export async function truncateAll(prisma: PrismaClient): Promise<void> {
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const tables = rows.map((r) => `"public"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} CASCADE`);
}
