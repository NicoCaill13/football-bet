import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { API_FOOTBALL_CLUB_LINKS } from '../../src/application/fixtures/api-football-club-links';
import { FOOTBALL_DATA_ORG } from '../../src/application/fixtures/sync-fixtures';
import { FOOTBALL_DATA_CO_UK_SEED } from '../../src/application/history/history-reference';
import { Instant } from '../../src/domain/shared/instant';
import { PrismaMarketDataSource } from '../../src/infrastructure/persistence/prisma-backtest-store';
import { PrismaPreMatchOddsStore } from '../../src/infrastructure/persistence/prisma-pre-match-odds-store';
import { PrismaSyncStatusReader } from '../../src/infrastructure/persistence/prisma-sync-status-reader';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

const PL = Object.entries(API_FOOTBALL_CLUB_LINKS.PL);
const HOUR = 3_600_000;

/** The real commands against synthetic replies: every club of the list, three PL matches. */
describe('link-odds-clubs and collect-odds CLI (integration)', () => {
  let prisma: PrismaClient;
  const now = Math.floor(Date.now() / 1000) * 1000;
  const kickoffs = [now + 3 * HOUR, now + 4 * HOUR, now + 2 * 60_000];
  const matchIds: string[] = [];
  const iso = (ms: number) =>
    new Date(ms).toISOString().replace('.000Z', '+00:00');
  const fixtures = kickoffs.map((k, i) => ({
    id: 100 + i,
    date: iso(k),
    home: PL[2 * i][1],
    away: PL[2 * i + 1][1],
  }));
  const link = (...args: string[]) => runCli('link-odds-clubs', args);
  const collect = (env: Record<string, string> = {}, args: string[] = []) =>
    runCli('collect-odds', args, {
      preload: join(__dirname, 'fake-odds.ts'),
      env: {
        API_FOOTBALL_KEY: 'synthetic-key',
        FAKE_FIXTURES: JSON.stringify(fixtures),
        FAKE_UPDATE: iso(now - HOUR),
        ...env,
      },
    });
  const stored = async () => ({
    snapshots: await prisma.marketSnapshot.count(),
    prices: await prisma.marketOutcomePrice.count(),
    odds: await prisma.sourceArtifact.count({
      where: { provider: { code: 'API_FOOTBALL' } },
    }),
    readings: await prisma.sourceCollection.count({
      where: { provider: { code: 'API_FOOTBALL' } },
    }),
  });

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    await prisma.marketOperator.createMany({
      data: [...FOOTBALL_DATA_CO_UK_SEED.operators],
    });
    const provider = await prisma.provider.create({
      data: { code: FOOTBALL_DATA_ORG, name: 'football-data.org' },
    });
    const artifact = await prisma.sourceArtifact.create({
      data: {
        sha256: 'a'.repeat(64),
        providerId: provider.id,
        mediaType: 'application/json',
        byteSize: 1,
        collectedAt: new Date(now - HOUR),
        collections: {
          create: {
            collectedAt: new Date(now - HOUR),
            originalName: 'synthetic',
            collection: {
              create: {
                providerId: provider.id,
                kind: 'LOCAL_FILE_IMPORT',
                status: 'COMPLETED',
                toolVersion: 'test',
                startedAt: new Date(now - HOUR),
                completedAt: new Date(now - HOUR),
              },
            },
          },
        },
      },
    });
    for (const [code, clubs] of Object.entries(API_FOOTBALL_CLUB_LINKS)) {
      const season = await prisma.season.create({
        data: {
          label: '2026-2027',
          startsOn: new Date('2026-08-01'),
          endsOn: new Date('2027-05-31'),
          competition: {
            create: { code, name: code, kind: 'DOMESTIC_LEAGUE' },
          },
        },
      });
      const teams = await Promise.all(
        Object.keys(clubs).map((name) =>
          prisma.team.create({ data: { name } }),
        ),
      );
      for (let i = 0; i < teams.length; i += 2) {
        const kickoff = code === 'PL' ? kickoffs[i / 2] : undefined;
        const match = await prisma.match.create({
          data: {
            seasonId: season.id,
            stageCode: 'REGULAR_SEASON',
            homeTeamId: teams[i].id,
            awayTeamId: teams[i + 1].id,
            ...(kickoff && {
              scheduleVersions: {
                create: {
                  version: 1,
                  scheduledKickoffAt: new Date(kickoff),
                  kickoffPrecision: 'EXACT_TIME',
                  status: 'SCHEDULED',
                  isConfirmed: true,
                  isNeutralVenue: false,
                  availableAt: new Date(now - HOUR),
                  availabilityQuality: 'OBSERVED',
                  sourceArtifactId: artifact.id,
                },
              },
            }),
          },
        });
        if (kickoff) matchIds.push(match.id);
      }
    }
  }, 60_000);

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('raises the clubs without a link, without any odds call', async () => {
    const { code, stdout, stderr } = collect();
    expect(code).toBe(1);
    expect(stdout).toContain('CLUB_NOT_LINKED');
    expect(stderr).toContain('Odds not read for 2 match(es)');
    expect((await stored()).snapshots).toBe(0);
  }, 60_000);

  it('shows the links, then writes them all once', async () => {
    const links = () => prisma.providerEntityMapping.count();
    expect(link().stdout).toContain('Already linked 0, to link 96.');
    expect(await links()).toBe(0);
    expect(link('--apply').stdout).toContain('Already linked 0, linked 96.');
    expect(await links()).toBe(96);
    expect(link('--apply').stdout).toContain('Already linked 96, linked 0.');
    expect(await links()).toBe(96);
  }, 60_000);

  it('writes no link at all when one club disagrees', async () => {
    const [first, second] = await prisma.providerEntityMapping.findMany({
      take: 2,
      orderBy: { externalId: 'asc' },
    });
    await prisma.providerEntityMapping.deleteMany({
      where: { id: { in: [first.id, second.id] } },
    });
    await prisma.team.update({
      where: { id: first.teamId as string },
      data: { name: 'Renamed' },
    });
    const { code, stderr } = link('--apply');
    expect(code).toBe(1);
    expect(stderr).toContain('Nothing written');
    expect(await prisma.providerEntityMapping.count()).toBe(94);
    await prisma.team.update({
      where: { id: first.teamId as string },
      data: {
        name: Object.values(API_FOOTBALL_CLUB_LINKS)
          .flatMap((c) => Object.entries(c))
          .find(([, id]) => String(id) === first.externalId)?.[0],
      },
    });
    expect(link('--apply').code).toBe(0);
  }, 60_000);

  it('stores the odds of the matches before their lock, with honest times', async () => {
    const { code, stdout, stderr } = collect();
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).not.toContain('synthetic-key');
    expect(stdout).toContain('missing PINNACLE BTTS');
    expect(stdout).toContain('Coverage PL PINNACLE MATCH_RESULT: 2');
    // The third match is past its lock.
    expect(stdout).toContain('Matches 2,');
    expect(await stored()).toEqual({
      snapshots: 10,
      prices: 24,
      odds: 2,
      readings: 2,
    });
    const snapshot = await prisma.marketSnapshot.findFirstOrThrow({
      include: { sourceArtifact: true },
    });
    expect(snapshot).toMatchObject({
      quotedAt: null,
      simultaneity: 'PROVIDER_GROUPED',
      declaredPhase: 'NONE',
      sourceArtifact: {
        publishedAt: new Date(now - HOUR),
        publishedAtQuality: 'PUBLISHED',
      },
    });
  }, 60_000);

  it('records a second reading of the same answer without copying the odds', async () => {
    const before = await stored();
    expect(collect().stdout).toContain('UNCHANGED');
    expect(await stored()).toEqual({ ...before, readings: 4 });
  }, 60_000);

  it('keeps a new update beside the earlier one', async () => {
    collect({ FAKE_UPDATE: iso(now - HOUR / 2) });
    expect(await stored()).toMatchObject({ snapshots: 20, odds: 4 });
  }, 60_000);

  it('stops on a refused quota or a spent budget, and says so', async () => {
    const before = await stored();
    const refused = collect({ FAKE_REFUSE: '1' });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('limit reached');
    const days = new Set(fixtures.slice(0, 2).map((f) => f.date.slice(0, 10)));
    const spent = collect({}, ['--max-calls', String(days.size)]);
    expect(spent.code).toBe(1);
    expect(spent.stdout.match(/NOT_READ/g)).toHaveLength(2);
    expect(spent.stderr).toContain('Call budget spent');
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('writes nothing when the lock is reached between reception and writing', async () => {
    const before = await stored();
    const outcome = await new PrismaPreMatchOddsStore(prisma).store({
      providerCode: 'API_FOOTBALL',
      toolVersion: 'test',
      matchId: matchIds[2],
      collectedAt: (now - HOUR) as Instant,
      reading: {
        requestPath: '/odds?fixture=102',
        sha256: 'b'.repeat(64),
        byteSize: 1,
        odds: {
          sourceUpdatedAt: (now - 2 * HOUR) as Instant,
          quotes: [
            {
              operator: 'BET365',
              market: 'BTTS',
              prices: { YES: '1.8', NO: '2' },
            },
          ],
          missing: [],
        },
      },
    });
    expect(outcome).toBe('LOCKED');
    expect(await stored()).toEqual(before);
  }, 60_000);

  it('stays invisible to the backtests and to the sync freshness', async () => {
    const quotes = await new PrismaMarketDataSource(prisma).loadMarketQuotes(
      'PL',
    );
    expect(quotes.size).toBe(0);
    expect(
      await new PrismaSyncStatusReader(prisma).latestSync(FOOTBALL_DATA_ORG),
    ).toBeNull();
  });
});
