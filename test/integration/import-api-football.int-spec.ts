import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { API_FOOTBALL } from '../../src/application/fixtures/api-football-reference';
import { FOOTBALL_DATA_ORG } from '../../src/application/fixtures/sync-fixtures';
import { createIdentityResolution } from '../../src/application/history/resolve-identities';
import { SystemClock } from '../../src/infrastructure/clock/system-clock';
import { PrismaIdentityResolutionStore } from '../../src/infrastructure/persistence/prisma-identity-resolution-store';
import { PrismaSyncStatusReader } from '../../src/infrastructure/persistence/prisma-sync-status-reader';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

/** The real command against synthetic provider replies: four PPL clubs, one season. */
describe('import-api-football CLI (integration, synthetic replies)', () => {
  let prisma: PrismaClient;
  const archive = mkdtempSync(join(tmpdir(), 'api-football-'));
  const run = (args: string[], env: Record<string, string> = {}) =>
    runCli('import-api-football', args, {
      preload: join(__dirname, 'fake-api-football.ts'),
      env: { API_FOOTBALL_KEY: 'synthetic-key', ...env },
    });
  const PPL = ['--competitions', 'PPL', '--seasons', '2023'];
  const DETAILS = [...PPL, '--details-dir', archive];

  /** Every stored fact, without ids nor collection instants. */
  const facts = async () => ({
    matches: await prisma.match.count(),
    schedules: await prisma.matchScheduleVersion.count(),
    results: await prisma.matchResultVersion.findMany({
      orderBy: { id: 'asc' },
    }),
    eligibility: await prisma.matchEligibilityVersion.count(),
    links: await prisma.providerEntityMapping.count(),
  });
  const createTeams = (providerCode: string) =>
    createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock: new SystemClock(),
      providerCode,
    }).createAllWithoutCandidates({ confirm: true, note: 'synthetic teams' });

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
  });

  afterAll(async () => {
    rmSync(archive, { recursive: true, force: true });
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('dry run: counts the calls and writes nothing', async () => {
    const { code, stdout, stderr } = run([...DETAILS, '--dry-run']);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).toContain('details calls left: 13');
    expect(run([...DETAILS, '--dry-run', '--group', '20']).stdout).toContain(
      'details calls left: 1',
    );
    expect(await prisma.provider.count()).toBe(0);
    expect(readdirSync(archive)).toEqual([]);
  }, 60_000);

  it('queues unknown clubs and creates no match for them', async () => {
    const { code, stdout } = run(PPL);
    expect(code).toBe(0);
    expect(stdout).toContain('unresolved clubs 4');
    expect(await prisma.match.count()).toBe(0);
  }, 60_000);

  it('imports the season with ESTIMATED availability, then changes nothing', async () => {
    await createTeams(API_FOOTBALL);
    const first = run(PPL);
    expect(first.stderr).toBe('');
    expect(first.stdout + first.stderr).not.toContain('synthetic-key');
    const stored = await facts();
    // 12 regular fixtures; the play-off and the match in play are left out.
    expect(stored.matches).toBe(12);
    expect(first.stdout).toContain('"STAGE_NOT_IMPORTED":1');
    expect(first.stdout).toContain('"NOT_FINISHED_DROPPED":1');
    expect(
      new Set(stored.results.map((r) => r.resultAvailabilityQuality)),
    ).toEqual(new Set(['ESTIMATED']));
    expect(run(PPL).code).toBe(0);
    expect(await facts()).toEqual(stored);
  }, 60_000);

  it('reports a different result and keeps the stored one', async () => {
    const before = await facts();
    const { code, stdout } = run(PPL, { FAKE_APIFB_SCORE: '9' });
    expect(code).toBe(0);
    expect(stdout).toContain('"RESULT_DISAGREES":12');
    expect(await facts()).toEqual(before);
  }, 60_000);

  it('never creates a match in a forecast league', async () => {
    const args = ['--competitions', 'L1', '--seasons', '2023'];
    expect(run(args).code).toBe(0);
    await createTeams(API_FOOTBALL);
    const before = await prisma.match.count();
    const { code, stdout } = run(args);
    expect(code).toBe(0);
    expect(stdout).toContain('"MATCH_NOT_IN_DATABASE":12');
    expect(await prisma.match.count()).toBe(before);
  }, 60_000);

  it('stops at the call budget, resumes, and downloads nothing twice', async () => {
    const first = run([...DETAILS, '--max-calls', '6']);
    expect(first.code).toBe(0);
    expect(first.stdout).toContain('details 5/13');
    expect(first.stdout).toContain('Call budget spent (6).');
    const second = run(DETAILS);
    expect(second.stdout).toContain('details 13/13');
    expect(second.stdout).toContain('team xG 12');
    expect(second.stdout).toContain('Calls: 9.');
    const third = run(DETAILS);
    expect(third.stdout).toContain('Calls: 1.');
    const grouped = mkdtempSync(join(tmpdir(), 'api-football-'));
    const all = run([...PPL, '--details-dir', grouped, '--group', '20']).stdout;
    rmSync(grouped, { recursive: true, force: true });
    expect(all).toContain('details 13/13');
    expect(all).toContain('Calls: 2.');
  }, 90_000);

  describe('store-match-details', () => {
    const store = (dir = archive) =>
      runCli('store-match-details', ['--details-dir', dir]);
    const rows = async () => ({
      xg: await prisma.matchExpectedGoals.findMany(),
      reds: await prisma.matchDismissals.findMany(),
      artifacts: await prisma.sourceArtifact.count(),
      collections: await prisma.sourceCollection.count(),
    });

    it('stores xG and red cards of linked matches, dated from their collection', async () => {
      const before = await facts();
      const { code, stdout, stderr } = store();
      expect(stderr).toBe('');
      expect(code).toBe(0);
      expect(stdout).toContain(
        'files 13, team xG 12, red cards known 12, {"STORED":12,"MATCH_NOT_LINKED":1}',
      );
      const { xg, reds } = await rows();
      expect(xg).toHaveLength(12);
      expect(Number(xg[0].homeExpectedGoals)).toBe(1.25);
      expect(new Set(xg.map((r) => r.availabilityQuality))).toEqual(
        new Set(['OBSERVED']),
      );
      expect(
        reds
          .filter((r) => r.homeFirstRedMinute ?? r.awayFirstRedMinute)
          .map((r) => [r.homeFirstRedMinute, r.awayFirstRedMinute]),
      ).toEqual([[null, 33]]);
      expect(await facts()).toEqual(before);
    }, 60_000);

    it('writes nothing the second time', async () => {
      const before = await rows();
      expect(store().stdout).toContain('"ALREADY_STORED":12');
      expect(await rows()).toEqual(before);
    }, 60_000);

    it('adds a corrected value from a later download, and only that', async () => {
      const before = await rows();
      const later = mkdtempSync(join(tmpdir(), 'api-football-'));
      const args = [...PPL, '--details-dir', later, '--group', '20'];
      expect(run(args, { FAKE_APIFB_XG: '1.30' }).code).toBe(0);
      expect(store(later).stdout).toContain('"STORED":12');
      const after = await rows();
      expect(after.xg).toHaveLength(24);
      expect(after.reds).toEqual(before.reds);
      // The first download is older: it never comes back as the latest value.
      expect(store().stdout).toContain('"ALREADY_STORED":12');
      expect((await rows()).xg).toHaveLength(24);
      rmSync(later, { recursive: true, force: true });
    }, 90_000);

    it('refuses an empty folder', () => {
      const empty = mkdtempSync(join(tmpdir(), 'api-football-'));
      const { code, stderr } = store(empty);
      rmSync(empty, { recursive: true, force: true });
      expect([code, stderr]).toEqual([1, 'No archived details there.\n']);
    }, 60_000);
  });

  it('fails without writing when the provider refuses the season', async () => {
    const before = await facts();
    const { code, stderr } = run(PPL, { FAKE_APIFB_REFUSE: '1' });
    expect(code).toBe(1);
    expect(stderr).toContain('PPL/2023');
    expect(await facts()).toEqual(before);
  }, 60_000);

  it('is never taken for the daily calendar sync', async () => {
    expect(
      await new PrismaSyncStatusReader(prisma).latestSync(FOOTBALL_DATA_ORG),
    ).toBeNull();
  });

  it.each([
    ['UCL', ['--competitions', 'UCL', '--seasons', '2023'], 'No API-Football'],
    ['no season', ['--competitions', 'PPL'], '--seasons'],
    ['a repository folder', [...PPL, '--details-dir', 'docs'], 'repository'],
    ['a wrong group', [...DETAILS, '--group', '21'], '--group'],
  ])(
    'refuses %s',
    (_, args, message) => {
      const { code, stderr } = run(args);
      expect(code).toBe(1);
      expect(stderr).toContain(message);
    },
    60_000,
  );
});
