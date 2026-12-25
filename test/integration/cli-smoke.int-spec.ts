import { PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

/** Smallest arguments that get each engine CLI past its usage check. */
const CLIS: readonly (readonly [string, readonly string[]])[] = [
  ['backtest-poisson', []],
  ['bootstrap', ['--comparison', 'absent.json']],
  ['compare-models', []],
  ['evaluate-published', []],
  ['evaluate-ucl', []],
  ['import-history', ['--coverage-only']],
  ['news', ['report']],
  ['predict-upcoming', []],
  ['report', []],
  ['resolve-identities', ['--list']],
  ['simulate', ['--bootstrap', 'absent.json']],
  ['sync-fixtures', []],
];

describe('engine CLIs (integration, empty database)', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    // Normally registered by the first import; resolve-identities needs it.
    await prisma.provider.create({
      data: { code: 'FOOTBALL_DATA_CO_UK', name: 'football-data.co.uk' },
    });
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it.each(CLIS)(
    '%s names the missing ENGINE_DATABASE_URL and exits 1',
    (name, args) => {
      const run = runCli(name, args, { env: { ENGINE_DATABASE_URL: '' } });
      expect(run.stderr).toBe('ENGINE_DATABASE_URL is required.\n');
      expect(run.code).toBe(1);
    },
    60_000,
  );

  it.each<[string, readonly string[], string]>([
    ['evaluate-published', [], 'No published prediction in this window.'],
    ['import-history', ['--coverage-only'], ''],
    ['news', ['report'], 'observationOnly'],
    ['report', [], 'Predictions {}'],
    ['resolve-identities', ['--list'], '0 pending team name(s)'],
  ])(
    '%s runs read-only on an empty database',
    async (name, args, expected) => {
      const run = runCli(name, args);
      expect(run.stderr).toBe('');
      expect(run.code).toBe(0);
      expect(run.stdout).toContain(expected);
      expect(await prisma.sourceCollection.count()).toBe(0);
    },
    60_000,
  );
});
