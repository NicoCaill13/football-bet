import { createHash } from 'node:crypto';
import { PrismaClient } from '.prisma/engine-client';
import {
  DEFAULT_PREDICT_UPCOMING_CONFIG,
  predictUpcoming,
} from '../../src/application/prediction/predict-upcoming';
import {
  CONSENSUS_PREDICT_CONFIG,
  predictConsensusUpcoming,
} from '../../src/application/prediction/predict-consensus-upcoming';
import { restitutePredictions } from '../../src/application/prediction/restitute-predictions';
import {
  PrismaLeagueDataSource,
  PrismaPredictionStore,
} from '../../src/infrastructure/persistence/prisma-backtest-store';
import {
  PrismaPublicationReader,
  PrismaPublicationStore,
} from '../../src/infrastructure/persistence/prisma-publication-store';
import { createTestClient, truncateAll } from './engine-test-db';
import { runCli } from './run-cli';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const hasher = {
  sha256: (t: string) => createHash('sha256').update(t, 'utf8').digest('hex'),
};
const config = { ...DEFAULT_PREDICT_UPCOMING_CONFIG, competitions: ['L1'] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * End-to-end Stage 1 production path on the test database: synthetic league (6 teams, 60 past
 * results), upcoming fixtures, champion Poisson, atomic publication, CLI restitution read side.
 */
describe('predict-upcoming and restitution (integration, synthetic league)', () => {
  let prisma: PrismaClient;
  let seasonId: string;
  let artifactIds: string[];
  let teams: string[];
  let artifactCounter = 0;

  const dbNow = async (): Promise<number> => {
    const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS "now"`;
    return now.getTime();
  };

  async function newArtifact(providerId: string, collectionId: string) {
    artifactCounter += 1;
    const collectedAt = new Date(Date.now() - 400 * DAY);
    const a = await prisma.sourceArtifact.create({
      data: {
        sha256: hasher.sha256(`artifact-${artifactCounter}`),
        providerId,
        mediaType: 'application/json',
        byteSize: 1,
        collectedAt,
        collections: {
          create: {
            collectionId,
            collectedAt,
            originalName: `a${artifactCounter}.json`,
          },
        },
      },
    });
    return a.id;
  }

  async function addMatch(
    home: string,
    away: string,
    kickoffMs: number,
    goals: [number, number] | null,
    schedule: { isConfirmed?: boolean; seasonId?: string } = {},
  ): Promise<{ matchId: string; scheduleVersionId: string }> {
    const match = await prisma.match.create({
      data: {
        seasonId: schedule.seasonId ?? seasonId,
        stageCode: 'REGULAR_SEASON',
        homeTeamId: home,
        awayTeamId: away,
      },
    });
    const s = await prisma.matchScheduleVersion.create({
      data: {
        matchId: match.id,
        version: 1,
        scheduledKickoffAt: new Date(kickoffMs),
        kickoffPrecision: 'EXACT_TIME',
        status: 'SCHEDULED',
        isConfirmed: schedule.isConfirmed ?? true,
        isNeutralVenue: false,
        availableAt: new Date(Math.min(kickoffMs, Date.now()) - 30 * DAY),
        availabilityQuality: 'OBSERVED',
        sourceArtifactId: artifactIds[0],
      },
    });
    const r = goals
      ? await prisma.matchResultVersion.create({
          data: {
            matchId: match.id,
            version: 1,
            kind: 'REGULATION_FINAL',
            homeGoals: goals[0],
            awayGoals: goals[1],
            resultAvailableAt: new Date(kickoffMs + 150 * MINUTE),
            resultAvailabilityQuality: 'ESTIMATED',
            sourceArtifactId: artifactIds[1],
          },
        })
      : null;
    // As the fixture sync does: an upcoming fixture has no eligibility version yet.
    if (!r) return { matchId: match.id, scheduleVersionId: s.id };
    await prisma.matchEligibilityVersion.create({
      data: {
        matchId: match.id,
        version: 1,
        resultVersionId: r.id,
        eligibleForRating: true,
        eligibleForGoalModel: true,
        eligibleForXgModel: false,
        eligibleForEvaluation: true,
        reason: 'REGULAR_RESULT',
        decidedBy: 'RULE',
        ruleVersion: 'test',
      },
    });
    return { matchId: match.id, scheduleVersionId: s.id };
  }

  const run = () =>
    predictUpcoming({
      source: new PrismaLeagueDataSource(prisma),
      predictions: new PrismaPredictionStore(prisma),
      publications: new PrismaPublicationStore(prisma),
      hasher,
      engineVersion: 'test-engine',
      config,
    });
  const restitute = () =>
    restitutePredictions({
      reader: new PrismaPublicationReader(prisma),
      windowDays: 8,
      lookbackDays: 1,
      lockBeforeKickoffMinutes: 5,
    });

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    const provider = await prisma.provider.create({
      data: { code: 'SYNTHETIC', name: 'Synthetic provider' },
    });
    const collection = await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind: 'API_SYNC',
        status: 'COMPLETED',
        toolVersion: 'test',
        startedAt: new Date(Date.now() - 400 * DAY),
      },
    });
    artifactIds = [
      await newArtifact(provider.id, collection.id),
      await newArtifact(provider.id, collection.id),
    ];
    const competition = await prisma.competition.create({
      data: { code: 'L1', name: 'Ligue 1', kind: 'DOMESTIC_LEAGUE' },
    });
    const season = async (y: number) =>
      (
        await prisma.season.create({
          data: {
            competitionId: competition.id,
            label: `${y}-${y + 1}`,
            startsOn: new Date(`${y}-07-01`),
            endsOn: new Date(`${y + 1}-06-30`),
          },
        })
      ).id;
    // Past results in two earlier seasons (one round robin each), upcoming fixtures in 2026-2027.
    const pastSeasons = [await season(2024), await season(2025)];
    seasonId = await season(2026);
    teams = [];
    for (let i = 1; i <= 6; i++) {
      teams.push(
        (await prisma.team.create({ data: { name: `Synth ${i}` } })).id,
      );
    }
    const start = Date.now() - 140 * DAY;
    let n = 0;
    for (let rep = 0; rep < 2; rep++) {
      for (const h of teams) {
        for (const a of teams) {
          if (h === a) continue;
          await addMatch(
            h,
            a,
            start + n * 2 * DAY,
            [(n * 7) % 4, (n * 5 + 1) % 3],
            {
              seasonId: pastSeasons[rep],
            },
          );
          n++;
        }
      }
    }
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('publishes confirmed fixtures in the window, idempotently, and restitutes them ACTIVE', async () => {
    const now = await dbNow();
    const ok = await addMatch(teams[0], teams[1], now + 2 * DAY, null);
    const provisional = await addMatch(
      teams[2],
      teams[3],
      now + 3 * DAY,
      null,
      {
        isConfirmed: false,
      },
    );
    await addMatch(teams[4], teams[5], now + 10 * DAY, null);

    const first = await run();
    expect(first.competitions[0]).toMatchObject({
      inWindow: 2,
      published: 1,
      skipped: { NOT_CONFIRMED: 1 },
    });
    const manifest = await prisma.experimentManifest.findUniqueOrThrow({
      where: { manifestSha256: first.manifestSha256 },
    });
    expect(manifest.runKind).toBe('PRE_MATCH');
    const stored = await prisma.prediction.findMany({
      where: { matchId: ok.matchId },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0].scheduleVersionId).toBe(ok.scheduleVersionId);
    expect(stored[0].lockAt.getTime()).toBe(now + 2 * DAY - 5 * MINUTE);
    expect(stored[0].decisionAt.getTime()).toBe(first.decisionAt);
    expect(
      await prisma.prediction.count({
        where: { matchId: provisional.matchId },
      }),
    ).toBe(0);

    const second = await run();
    expect(second.manifestSha256).toBe(first.manifestSha256);
    expect(second.competitions[0]).toMatchObject({
      published: 0,
      alreadyPublished: 1,
    });
    expect(
      await prisma.prediction.count({ where: { matchId: ok.matchId } }),
    ).toBe(1);

    const report = await restitute();
    const row = report.predictions.find(
      (p) => p.prediction.predictionId === stored[0].id,
    )!;
    expect(row.status).toBe('ACTIVE');
    expect(row.probabilities).not.toBeNull();
    expect(report.coverage).toEqual([
      { competitionCode: 'L1', upcoming: 2, confirmed: 1 },
    ]);
  });

  it('publishes the consensus next to Poisson, and reports each model apart', async () => {
    const consensus = () =>
      predictConsensusUpcoming({
        source: new PrismaLeagueDataSource(prisma),
        predictions: new PrismaPredictionStore(prisma),
        publications: new PrismaPublicationStore(prisma),
        hasher,
        engineVersion: 'test-engine',
        config: { ...CONSENSUS_PREDICT_CONFIG, competitions: ['L1'] },
      });
    const poisson = () =>
      prisma.prediction.findMany({
        where: { model: 'POISSON' },
        include: { matchResult: true, overUnder25: true, btts: true },
      });
    const before = await poisson();
    expect(before).toHaveLength(1);

    const first = await consensus();
    expect(first.competitions[0]).toMatchObject({
      published: 1,
      skipped: { NOT_CONFIRMED: 1 },
    });
    expect((await consensus()).competitions[0]).toMatchObject({
      published: 0,
      alreadyPublished: 1,
    });
    expect(await poisson()).toEqual(before);

    const report = await restitute();
    expect(report.predictions.map((p) => p.prediction.model).sort()).toEqual([
      'CONSENSUS_INDEPENDENT',
      'POISSON',
    ]);
    const { stdout } = runCli('report');
    expect(stdout).toContain(
      'active predictions {"POISSON":1,"CONSENSUS_INDEPENDENT (observation)":1}',
    );
  });

  it('never restitutes probabilities after lockAt, nor on a superseded schedule', async () => {
    const now = await dbNow();
    // lockAt 3 s away on the database clock.
    const closing = await addMatch(
      teams[1],
      teams[2],
      now + 5 * MINUTE + 3_000,
      null,
    );
    const moved = await addMatch(teams[3], teams[4], now + 3 * DAY, null);
    // New data means a new manifest: the earlier fixture is republished on it as well (3).
    const r = await run();
    expect(r.competitions[0].published).toBe(3);
    expect(
      await prisma.prediction.count({ where: { matchId: closing.matchId } }),
    ).toBe(1);
    expect(
      await prisma.prediction.count({ where: { matchId: moved.matchId } }),
    ).toBe(1);

    await prisma.matchScheduleVersion.create({
      data: {
        matchId: moved.matchId,
        version: 2,
        scheduledKickoffAt: new Date(now + 4 * DAY),
        kickoffPrecision: 'EXACT_TIME',
        status: 'SCHEDULED',
        isConfirmed: true,
        isNeutralVenue: false,
        availableAt: new Date(now),
        availabilityQuality: 'OBSERVED',
        sourceArtifactId: artifactIds[1],
      },
    });
    await sleep(3_500);
    const report = await restitute();
    const byMatch = (matchId: string) =>
      report.predictions.find(
        (p) =>
          p.prediction.scheduleVersionId ===
          (matchId === closing.matchId
            ? closing.scheduleVersionId
            : moved.scheduleVersionId),
      )!;
    expect(byMatch(closing.matchId)).toMatchObject({
      status: 'EXPIRED',
      probabilities: null,
    });
    expect(byMatch(moved.matchId)).toMatchObject({
      status: 'SUPERSEDED',
      probabilities: null,
    });

    // A new run after lockAt writes nothing for the closed match.
    const again = await run();
    expect(
      await prisma.prediction.count({ where: { matchId: closing.matchId } }),
    ).toBe(1);
    expect(again.competitions[0].skipped).not.toHaveProperty(
      'PUBLICATION_REJECTED_BY_DATABASE_GUARD',
    );
  });
});
