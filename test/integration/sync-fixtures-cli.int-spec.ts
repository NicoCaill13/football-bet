import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

describe('sync-fixtures CLI (integration, synthetic replies)', () => {
  let prisma: PrismaClient;
  const sync = (args: string[], failing = '') =>
    runCli('sync-fixtures', args, {
      preload: join(__dirname, 'fake-football-data-org.ts'),
      env: {
        FOOTBALL_DATA_ORG_API_KEY: 'synthetic-key',
        FAKE_FDORG_FAILING: failing,
      },
    });
  const statuses = async () =>
    (await prisma.sourceCollection.findMany()).map((c) => c.status);

  beforeEach(async () => {
    prisma ??= createTestClient();
    await truncateAll(prisma);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('exits 1 and names the incomplete targets, after processing all of them', async () => {
    const run = sync(['--seasons', '2026'], 'FL1,SA');
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'Incomplete sync: FL1/2026 (HTTP_ERROR), SA/2026 (HTTP_ERROR).',
    );
    expect(run.stdout + run.stderr).not.toContain('synthetic-key');
    expect(await statuses()).toEqual(['FAILED']);
    expect(await prisma.sourceArtifactCollection.count()).toBe(6);
  }, 60_000);

  it('exits 0 with every default target when all are complete', async () => {
    const run = sync([]);
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    expect(await statuses()).toEqual(['COMPLETED']);
    expect(await prisma.sourceArtifactCollection.count()).toBe(8);
  }, 60_000);
});
