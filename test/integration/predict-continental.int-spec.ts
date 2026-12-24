import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { depositNews } from '../../src/application/news/deposit-news';
import { predictContinentalUpcoming } from '../../src/application/prediction/predict-continental-upcoming';
import { predictUpcoming } from '../../src/application/prediction/predict-upcoming';
import { restitutePredictions } from '../../src/application/prediction/restitute-predictions';
import { CONTINENTAL_FIT_VERSION } from '../../src/domain/model/continental-fit';
import { Instant } from '../../src/domain/shared/instant';
import { FileNewsTextStore } from '../../src/infrastructure/news/file-news-text-store';
import { PrismaNewsStore } from '../../src/infrastructure/news/prisma-news-store';
import {
  PrismaBacktestDataSource,
  PrismaPredictionStore,
} from '../../src/infrastructure/persistence/prisma-backtest-store';
import {
  PrismaPublicationReader,
  PrismaPublicationStore,
} from '../../src/infrastructure/persistence/prisma-publication-store';
import { day, league } from '../support/synthetic-world';
import { createTestClient, truncateAll } from './engine-test-db';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const LEAGUES = ['L1', 'LL', 'PPL'];
const SEASONS = ['2025-2026', '2026-2027'];

interface Row {
  readonly seasonId: string;
  readonly stageCode: string;
  readonly home: string;
  readonly away: string;
  readonly kickoff: number;
  readonly goals: readonly [number, number] | null;
}

/**
 * End-to-end UCL production path on the test database, with the shipped configuration. The whole
 * history is collected one day before the run, as in the real database.
 */
describe('predict-continental-upcoming (integration, synthetic leagues and cup)', () => {
  let prisma: PrismaClient;
  let artifactId: string;
  const seasonIds = new Map<string, string>();
  const teamIds = new Map<string, string>();

  const dbNow = async (): Promise<number> => {
    const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS "now"`;
    return now.getTime();
  };

  /** Returns the match ids, in input order. */
  async function store(rows: readonly Row[]): Promise<string[]> {
    const all = rows.map((r) => ({
      ...r,
      id: randomUUID(),
      result: randomUUID(),
    }));
    const played = all.filter((r) => r.goals !== null);
    await prisma.match.createMany({
      data: all.map((r) => ({
        id: r.id,
        seasonId: r.seasonId,
        stageCode: r.stageCode,
        homeTeamId: teamIds.get(r.home)!,
        awayTeamId: teamIds.get(r.away)!,
      })),
    });
    await prisma.matchScheduleVersion.createMany({
      data: all.map((r) => ({
        matchId: r.id,
        version: 1,
        scheduledKickoffAt: new Date(r.kickoff),
        kickoffPrecision: 'EXACT_TIME' as const,
        status: 'SCHEDULED' as const,
        isConfirmed: true,
        isNeutralVenue: false,
        availableAt: new Date(r.kickoff - 7 * DAY),
        availabilityQuality: 'ESTIMATED' as const,
        sourceArtifactId: artifactId,
      })),
    });
    await prisma.matchResultVersion.createMany({
      data: played.map((r) => ({
        id: r.result,
        matchId: r.id,
        version: 1,
        kind: 'REGULATION_FINAL' as const,
        homeGoals: r.goals![0],
        awayGoals: r.goals![1],
        resultAvailableAt: new Date(r.kickoff + 150 * MINUTE),
        resultAvailabilityQuality: 'ESTIMATED' as const,
        sourceArtifactId: artifactId,
      })),
    });
    await prisma.matchEligibilityVersion.createMany({
      data: played.map((r) => ({
        matchId: r.id,
        version: 1,
        resultVersionId: r.result,
        eligibleForRating: true,
        eligibleForGoalModel: true,
        eligibleForXgModel: false,
        eligibleForEvaluation: true,
        reason: 'REGULAR_RESULT' as const,
        decidedBy: 'RULE' as const,
        ruleVersion: 'test',
      })),
    });
    return all.map((r) => r.id);
  }

  const upcoming = async (home: string, away: string, kickoff: number) =>
    (
      await store([
        {
          seasonId: seasonIds.get(`UCL|${SEASONS[1]}`)!,
          stageCode: 'LEAGUE_STAGE',
          home,
          away,
          kickoff,
          goals: null,
        },
      ])
    )[0];

  /** `decisionAt` replaces only the T of the run, never the clock used at publication. */
  const runDeps = (decisionAt?: number) => {
    const publications = new PrismaPublicationStore(prisma);
    if (decisionAt !== undefined) {
      jest
        .spyOn(publications, 'databaseNow')
        .mockResolvedValue(decisionAt as Instant);
    }
    return {
      source: new PrismaBacktestDataSource(prisma),
      predictions: new PrismaPredictionStore(prisma),
      publications,
      hasher: {
        sha256: (t: string) =>
          createHash('sha256').update(t, 'utf8').digest('hex'),
      },
      engineVersion: 'test-engine',
    };
  };
  const run = (decisionAt?: number) =>
    predictContinentalUpcoming(runDeps(decisionAt));

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    const now = await dbNow();
    const provider = await prisma.provider.create({
      data: { code: 'SYNTHETIC', name: 'Synthetic provider' },
    });
    const collection = await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind: 'API_SYNC',
        status: 'COMPLETED',
        toolVersion: 'test',
        startedAt: new Date(now - DAY),
      },
    });
    const collectedAt = new Date(now - DAY);
    const artifact = await prisma.sourceArtifact.create({
      data: {
        sha256: createHash('sha256').update('artifact').digest('hex'),
        providerId: provider.id,
        mediaType: 'application/json',
        byteSize: 1,
        collectedAt,
        collections: {
          create: {
            collectionId: collection.id,
            collectedAt,
            originalName: 'a.json',
          },
        },
      },
    });
    artifactId = artifact.id;
    for (const code of [...LEAGUES, 'UCL']) {
      const competition = await prisma.competition.create({
        data: {
          code,
          name: `Synthetic ${code}`,
          kind: code === 'UCL' ? 'CONTINENTAL_CLUB' : 'DOMESTIC_LEAGUE',
        },
      });
      for (const label of SEASONS) {
        const season = await prisma.season.create({
          data: {
            competitionId: competition.id,
            label,
            startsOn: new Date(`${label.slice(0, 4)}-07-01`),
            endsOn: new Date(`${label.slice(5)}-06-30`),
          },
        });
        seasonIds.set(`${code}|${label}`, season.id);
      }
    }
    const clubs = (code: string) =>
      Array.from({ length: 6 }, (_, i) => `${code}-${i + 1}`);
    for (const name of [...LEAGUES.flatMap(clubs), 'Outsider']) {
      teamIds.set(name, (await prisma.team.create({ data: { name } })).id);
    }
    // Two league seasons of 45 days, 300 and 100 days ago.
    const rows = LEAGUES.flatMap((code) =>
      SEASONS.flatMap((label, s) =>
        league(code, 2025, clubs(code)).map((r): Row => ({
          seasonId: seasonIds.get(`${code}|${label}`)!,
          stageCode: 'REGULAR_SEASON',
          home: r.homeTeamId,
          away: r.awayTeamId,
          kickoff:
            now -
            (s === 0 ? 300 : 100) * DAY +
            (r.schedule.scheduledKickoffAt - day(2025, 0)),
          goals: [r.result!.homeGoals, r.result!.awayGoals],
        })),
      ),
    );
    // Past cup: 18 matches linking the three leagues, after the first league season.
    const cup = [0, 1, 2, 3, 4, 5].flatMap((round) =>
      [
        ['L1', 'LL'],
        ['LL', 'PPL'],
        ['PPL', 'L1'],
      ].map(([h, a], k): Row => ({
        seasonId: seasonIds.get(`UCL|${SEASONS[0]}`)!,
        stageCode: 'LEAGUE_STAGE',
        home: `${h}-${round + 1}`,
        away: `${a}-${((round + 1) % 6) + 1}`,
        kickoff: now - (240 - 7 * round) * DAY,
        goals: [(round + k) % 4, (round * k + 1) % 3],
      })),
    );
    await store([...rows, ...cup]);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('publishes the Big Five match under its own manifest, skips the others, and is idempotent', async () => {
    const now = await dbNow();
    const open = await upcoming('L1-1', 'LL-2', now + 2 * DAY);
    await upcoming('L1-3', 'PPL-1', now + 2 * DAY);
    await upcoming('LL-4', 'Outsider', now + 2 * DAY);

    const first = await run();
    expect(first.competitions).toEqual([
      {
        competitionCode: 'UCL',
        inWindow: 3,
        published: 1,
        alreadyPublished: 0,
        skipped: { CONTEXT_LEAGUE_NOT_OPEN: 1, LEAGUE_NOT_COVERED: 1 },
      },
    ]);
    const manifests = await prisma.experimentManifest.findMany();
    expect(manifests).toHaveLength(1);
    expect(manifests[0]).toMatchObject({
      runKind: 'PRE_MATCH',
      modelVersion: CONTINENTAL_FIT_VERSION,
    });
    const stored = await prisma.prediction.findMany({
      include: { matchResult: true, overUnder25: true, btts: true },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      matchId: open,
      manifestId: manifests[0].id,
      model: 'POISSON',
      scopeKey: 'competition=UCL;perimeter=PRODUCTION',
      decisionAt: new Date(first.decisionAt),
      lockAt: new Date(now + 2 * DAY - 5 * MINUTE),
    });
    const { homeWin, draw, awayWin } = stored[0].matchResult!;
    expect(Number(homeWin) + Number(draw) + Number(awayWin)).toBeCloseTo(1, 9);
    expect(stored[0].overUnder25).not.toBeNull();
    expect(stored[0].btts).not.toBeNull();

    const second = await run();
    expect(second.manifestSha256).toBe(first.manifestSha256);
    expect(second.competitions[0]).toMatchObject({
      published: 0,
      alreadyPublished: 1,
    });
    expect(await prisma.prediction.count()).toBe(1);

    const report = await restitutePredictions({
      reader: new PrismaPublicationReader(prisma),
      windowDays: 8,
      lookbackDays: 1,
      lockBeforeKickoffMinutes: 5,
    });
    expect(report.predictions).toHaveLength(1);
    expect(report.predictions[0]).toMatchObject({
      status: 'ACTIVE',
      prediction: { predictionId: stored[0].id, competitionCode: 'UCL' },
    });
  });

  it('writes nothing once lockAt is reached, before or during the run', async () => {
    const now = await dbNow();
    const locked = await upcoming('L1-2', 'LL-3', now + 5 * MINUTE);
    const atStart = await run();
    expect(atStart.competitions[0].skipped).toMatchObject({ LOCKED: 1 });

    // T one minute earlier, before lockAt: only the publication clock can refuse the match.
    const during = await run(now - MINUTE);
    expect(during.competitions[0].skipped).toMatchObject({
      PUBLICATION_LOCKED: 1,
    });
    expect(await prisma.prediction.count({ where: { matchId: locked } })).toBe(
      0,
    );
  });

  it('gives the same Big Five and UCL output without news, with news, and with contradictory news', async () => {
    const now = await dbNow();
    const season = await prisma.season.create({
      data: {
        competition: { connect: { code: 'L1' } },
        label: '2027-2028',
        startsOn: new Date('2027-07-01'),
        endsOn: new Date('2028-06-30'),
      },
    });
    await store([
      {
        seasonId: season.id,
        stageCode: 'REGULAR_SEASON',
        home: 'L1-1',
        away: 'L1-2',
        kickoff: now + 2 * DAY,
        goals: null,
      },
    ]);
    const decisionAt = await dbNow();

    /** Everything a run decides, stores and restitutes, without random identifiers. */
    const observe = async () => {
      // TRUNCATE bypasses the immutability triggers (test database only).
      await prisma.$executeRaw`TRUNCATE "Prediction", "ExperimentManifest" CASCADE`;
      const bigFive = await predictUpcoming(runDeps(decisionAt));
      const ucl = await run(decisionAt);
      const stored = await prisma.prediction.findMany({
        include: {
          manifest: true,
          matchResult: true,
          overUnder25: true,
          btts: true,
        },
        orderBy: [{ matchId: 'asc' }, { model: 'asc' }],
      });
      const restituted = await restitutePredictions({
        reader: new PrismaPublicationReader(prisma),
        windowDays: 8,
        lookbackDays: 1,
        lockBeforeKickoffMinutes: 5,
      });
      const generated = new Set([
        'id',
        'manifestId',
        'predictionId',
        'createdAt',
        'publishedAt',
        'checkedAt',
        'from',
        'to',
      ]);
      return JSON.parse(
        JSON.stringify({ bigFive, ucl, stored, restituted }, (key, value) =>
          generated.has(key) ? undefined : value,
        ),
      );
    };

    const directory = await mkdtemp(join(tmpdir(), 'news-isolation-'));
    const deposit = async (club: string, text: string) => {
      const result = await depositNews({
        store: new PrismaNewsStore(prisma),
        texts: new FileNewsTextStore(directory),
        bytes: Buffer.from(text),
        confirmed: true,
        raw: {
          team: teamIds.get(club),
          url: 'https://club.example/news',
          publishedAt: new Date(now - 60 * MINUTE).toISOString(),
          language: 'en',
          source: 'CLUB_STATEMENT',
          rights: 'OWN_NOTE',
        },
      });
      expect(result).toMatchObject({
        ok: true,
        value: { outcome: 'DEPOSITED' },
      });
    };
    try {
      const without = await observe();
      expect(without.bigFive.competitions[0]).toMatchObject({ published: 1 });
      expect(without.ucl.competitions[0]).toMatchObject({
        published: 1,
        skipped: { CONTEXT_LEAGUE_NOT_OPEN: 1, LEAGUE_NOT_COVERED: 1 },
      });

      await deposit('L1-1', 'Out: John Smith, Paul Brown, Mark Green.');
      await deposit('LL-2', 'Adam White is suspended.');
      expect(await prisma.newsEvent.count()).toBe(4);
      expect(await observe()).toEqual(without);

      await deposit(
        'L1-1',
        'John Smith is available. Paul Brown is available.',
      );
      await deposit('LL-2', 'Adam White is available.');
      expect(await prisma.newsEvent.count()).toBe(7);
      expect(await observe()).toEqual(without);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
