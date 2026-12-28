import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CollectionStatus, PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';
import { GitSandbox } from './git-sandbox';
import { runCli } from './run-cli';

describe('predict-upcoming CLI (integration)', () => {
  let prisma: PrismaClient;
  const sandbox = new GitSandbox();
  const reports = mkdtempSync(join(tmpdir(), 'predict-upcoming-'));
  const predict = (args: string[] = [], preload?: string) =>
    runCli('predict-upcoming', args, { cwd: sandbox.dir, preload });
  const expectNothingWritten = async () => {
    expect(await prisma.experimentManifest.count()).toBe(0);
    expect(await prisma.prediction.count()).toBe(0);
  };

  const HOUR = 3_600_000;
  const sync = (args: string[] = [], failing = '') =>
    runCli('sync-fixtures', args, {
      preload: join(__dirname, 'fake-football-data-org.ts'),
      env: {
        FOOTBALL_DATA_ORG_API_KEY: 'synthetic-key',
        FAKE_FDORG_FAILING: failing,
      },
    });
  /** A later collection than any existing one, without any artifact. */
  const addCollection = async (
    kind: 'API_SYNC' | 'LOCAL_FILE_IMPORT',
    status: CollectionStatus,
  ) => {
    const provider = await prisma.provider.upsert({
      where: { code: 'FOOTBALL_DATA_ORG' },
      create: { code: 'FOOTBALL_DATA_ORG', name: 'football-data.org' },
      update: {},
    });
    await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind,
        status,
        toolVersion: 'test',
        startedAt: new Date(),
        completedAt: status === 'RUNNING' ? null : new Date(),
      },
    });
  };
  const expectRefused = async (reason: string) => {
    const run = predict();
    expect(run.stderr).toContain(`Publication refused: ${reason}`);
    expect(run.code).toBe(1);
    await expectNothingWritten();
  };

  beforeEach(async () => {
    prisma ??= createTestClient();
    await truncateAll(prisma);
    sandbox.clean();
  });

  afterAll(async () => {
    sandbox.remove();
    rmSync(reports, { recursive: true, force: true });
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('refuses a working tree with an untracked file', async () => {
    sandbox.addUntrackedFile();
    const run = predict();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('Uncommitted changes');
    await expectNothingWritten();
  }, 60_000);

  it('has no --allow-dirty option', async () => {
    sandbox.addUntrackedFile();
    const run = predict(['--allow-dirty']);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("Unknown option '--allow-dirty'");
    await expectNothingWritten();
  }, 60_000);

  it('refuses without any API sync, local imports not counting', async () => {
    await expectRefused('NO_SYNC');
    await addCollection('LOCAL_FILE_IMPORT', 'COMPLETED');
    await expectRefused('NO_SYNC');
  }, 60_000);

  it.each(['RUNNING', 'FAILED'] as const)(
    'refuses a %s latest sync, even after a complete one',
    async (status) => {
      expect(sync().code).toBe(0);
      await addCollection('API_SYNC', status);
      await expectRefused('SYNC_NOT_COMPLETED');
    },
    60_000,
  );

  it('refuses after a sync with one failing competition', async () => {
    expect(sync([], 'DED').code).toBe(1);
    await expectRefused('SYNC_NOT_COMPLETED');
  }, 60_000);

  it('refuses a successful partial sync, or another season', async () => {
    expect(sync().code).toBe(0);
    expect(sync(['--competitions', 'FL1']).code).toBe(0);
    await expectRefused('SYNC_INCOMPLETE_COVERAGE');
    expect(sync(['--seasons', '2024']).code).toBe(0);
    await expectRefused('SYNC_INCOMPLETE_COVERAGE');
  }, 60_000);

  it('refuses a sync completed more than 26 hours ago or in the future', async () => {
    expect(sync().code).toBe(0);
    const completedAt = (offset: number) =>
      prisma.sourceCollection.updateMany({
        data: { completedAt: new Date(Date.now() + offset) },
      });
    await completedAt(-26 * HOUR - 60_000);
    await expectRefused('SYNC_TOO_OLD');
    await completedAt(HOUR);
    await expectRefused('SYNC_IN_FUTURE');
  }, 60_000);

  it('runs the three models on a clean tree after a complete and recent sync', async () => {
    expect(sync().code).toBe(0);
    const run = predict();
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    const manifests = await prisma.experimentManifest.findMany();
    expect(manifests).toHaveLength(3);
    expect(run.stdout).toContain(`engine ${sandbox.git('rev-parse', 'HEAD')})`);
    expect(run.stdout).not.toContain('-dirty');
  }, 60_000);

  it('ends with code 0, a warning and a FAILED field when the consensus breaks', async () => {
    expect(sync().code).toBe(0);
    const file = join(reports, 'failed.json');
    const run = predict(
      ['--report', file],
      join(__dirname, 'failing-consensus.ts'),
    );
    expect(run.code).toBe(0);
    expect(run.stderr).toContain('WARNING: CONSENSUS_INDEPENDENT');
    expect(run.stderr).toContain('synthetic consensus failure');
    const report = JSON.parse(readFileSync(file, 'utf8'));
    expect(report.CONSENSUS_INDEPENDENT).toEqual({
      status: 'FAILED',
      cause: 'synthetic consensus failure',
    });
    expect(report.competitions).toHaveLength(5);
    expect(report.continental.competitions).toHaveLength(1);
  }, 60_000);
});
