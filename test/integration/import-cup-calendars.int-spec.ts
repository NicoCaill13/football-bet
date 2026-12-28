import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

/** The real command against synthetic replies: the cup is played by the clubs of league 61. */
describe('import-cup-calendars CLI (integration, synthetic replies)', () => {
  let prisma: PrismaClient;
  let providerId: string;
  const teams: string[] = [];
  const run = (args: string[], env: Record<string, string> = {}) =>
    runCli('import-cup-calendars', args, {
      preload: join(__dirname, 'fake-api-football.ts'),
      env: { API_FOOTBALL_KEY: 'synthetic-key', ...env },
    });
  const CUP = ['--competitions', 'COUPE_DE_FRANCE', '--seasons', '2023'];
  const link = (teamId: string, externalId: string) =>
    prisma.providerEntityMapping.create({
      data: {
        providerId,
        entityType: 'TEAM',
        externalId,
        teamId,
        validFrom: new Date(0),
        origin: 'SEED',
      },
    });
  const stored = async () => ({
    entries: await prisma.teamCalendarEntry.count(),
    coverage: await prisma.calendarCoverage.count(),
    artifacts: await prisma.sourceArtifact.count(),
    collections: await prisma.sourceCollection.count(),
    matches: await prisma.match.count(),
    teams: await prisma.team.count(),
  });

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    providerId = (
      await prisma.provider.create({
        data: { code: 'API_FOOTBALL', name: 'API-Football' },
      })
    ).id;
    for (const name of ['Synthetic A', 'Synthetic B'])
      teams.push((await prisma.team.create({ data: { name } })).id);
    await link(teams[0], '610');
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('refuses a calendar while the league season is missing', async () => {
    const before = await stored();
    const { code, stdout } = run(CUP);
    expect(code).toBe(1);
    expect(stdout).toContain('league season missing (L1)');
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('refuses it while a club of the league is not linked, and names the club', async () => {
    await prisma.season.create({
      data: {
        label: '2023-2024',
        startsOn: new Date('2023-08-01'),
        endsOn: new Date('2024-05-31'),
        competition: {
          create: { code: 'L1', name: 'Ligue 1', kind: 'DOMESTIC_LEAGUE' },
        },
        matches: {
          create: {
            stageCode: 'REGULAR_SEASON',
            homeTeamId: teams[0],
            awayTeamId: teams[1],
          },
        },
      },
    });
    const before = await stored();
    const { code, stdout } = run(CUP);
    expect(code).toBe(1);
    expect(stdout).toContain('clubs not linked: Synthetic B');
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('stores the dates of linked clubs only, and the proof of a full reading', async () => {
    await link(teams[1], '611');
    const before = await stored();
    const { code, stdout, stderr } = run(CUP);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).not.toContain('synthetic-key');
    expect(stdout).toContain('played 13, linked clubs 2, entries added 13');
    expect(await stored()).toEqual({
      ...before,
      entries: 13,
      coverage: 1,
      artifacts: before.artifacts + 1,
      collections: before.collections + 1,
    });
    const coverage = await prisma.calendarCoverage.findFirstOrThrow({
      include: { sourceArtifact: true },
    });
    expect(coverage).toMatchObject({
      providerCompetitionId: '66',
      seasonLabel: '2023-2024',
      playedFixtures: 13,
    });
    expect(
      coverage.sourceArtifact.collectedAt.getTime() -
        coverage.completeBefore.getTime(),
    ).toBe(86_400_000);
  }, 60_000);

  it('adds nothing when the same answer is read again', async () => {
    const before = await stored();
    expect(run(CUP).stdout).toContain('entries added 0');
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('completes the calendar of a club linked later', async () => {
    const late = await prisma.team.create({ data: { name: 'Synthetic C' } });
    await link(late.id, '612');
    expect(run(CUP).stdout).toContain('linked clubs 3, entries added 6');
    expect((await stored()).coverage).toBe(1);
  }, 60_000);

  it('stores nothing when the provider refuses, or for an unknown competition', async () => {
    const before = await stored();
    const refused = run(CUP, { FAKE_APIFB_REFUSE: '1' });
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain('season not in plan');
    const unknown = run(['--competitions', 'XX', '--seasons', '2023']);
    expect(unknown.stderr).toContain('Unknown competition "XX"');
    expect(await stored()).toEqual(before);
  }, 60_000);
});
