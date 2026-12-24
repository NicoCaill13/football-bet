import { PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';
import { GitSandbox } from './git-sandbox';
import { runCli } from './run-cli';

describe('predict-upcoming CLI (integration)', () => {
  let prisma: PrismaClient;
  const sandbox = new GitSandbox();
  const predict = (args: string[] = []) =>
    runCli('predict-upcoming', args, { cwd: sandbox.dir });
  const expectNothingWritten = async () => {
    expect(await prisma.experimentManifest.count()).toBe(0);
    expect(await prisma.prediction.count()).toBe(0);
  };

  beforeEach(async () => {
    prisma ??= createTestClient();
    await truncateAll(prisma);
    sandbox.clean();
  });

  afterAll(async () => {
    sandbox.remove();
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
});
