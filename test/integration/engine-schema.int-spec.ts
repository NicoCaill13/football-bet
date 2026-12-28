import { Prisma, PrismaClient } from '.prisma/engine-client';
import { createTestClient, truncateAll } from './engine-test-db';

// Synthetic data only. Fixed instants: no wall clock involved.
const T0 = new Date('2024-08-01T00:00:00.000Z');
const KICKOFF = new Date('2024-08-17T15:00:00.000Z');
const LOCK = new Date('2024-08-17T14:55:00.000Z');
const DECISION = new Date('2024-08-17T10:00:00.000Z');
const sha = (c: string): string => c.repeat(64);

interface Seed {
  providerId: string;
  collectionId: string;
  artifactId: string;
  competitionId: string;
  seasonId: string;
  homeTeamId: string;
  awayTeamId: string;
  matchId: string;
  scheduleVersionId: string;
  operatorId: string;
  manifestId: string;
}

async function seed(prisma: PrismaClient): Promise<Seed> {
  const provider = await prisma.provider.create({
    data: { code: 'SYNTHETIC', name: 'Synthetic provider' },
  });
  const collection = await prisma.sourceCollection.create({
    data: {
      providerId: provider.id,
      kind: 'LOCAL_FILE_IMPORT',
      status: 'COMPLETED',
      toolVersion: 'test',
      startedAt: T0,
    },
  });
  const artifact = await prisma.sourceArtifact.create({
    data: {
      sha256: sha('a'),
      providerId: provider.id,
      mediaType: 'text/csv',
      byteSize: 10,
      collectedAt: T0,
      collections: {
        create: {
          collectionId: collection.id,
          collectedAt: T0,
          originalName: 'synthetic.csv',
        },
      },
    },
  });
  const competition = await prisma.competition.create({
    data: { code: 'L1', name: 'Ligue 1', kind: 'DOMESTIC_LEAGUE' },
  });
  const season = await prisma.season.create({
    data: {
      competitionId: competition.id,
      label: '2024/25',
      startsOn: new Date('2024-08-01'),
      endsOn: new Date('2025-06-30'),
    },
  });
  const home = await prisma.team.create({ data: { name: 'Home FC' } });
  const away = await prisma.team.create({ data: { name: 'Away FC' } });
  const match = await prisma.match.create({
    data: {
      seasonId: season.id,
      stageCode: 'REGULAR_SEASON',
      homeTeamId: home.id,
      awayTeamId: away.id,
    },
  });
  const schedule = await prisma.matchScheduleVersion.create({
    data: {
      matchId: match.id,
      version: 1,
      scheduledKickoffAt: KICKOFF,
      kickoffPrecision: 'EXACT_TIME',
      status: 'SCHEDULED',
      isConfirmed: true,
      isNeutralVenue: false,
      availableAt: T0,
      availabilityQuality: 'OBSERVED',
      sourceArtifactId: artifact.id,
    },
  });
  const operator = await prisma.marketOperator.create({
    data: { code: 'BET365', name: 'Bet365', kind: 'BOOKMAKER' },
  });
  const manifest = await prisma.experimentManifest.create({
    data: {
      manifestSha256: sha('b'),
      runKind: 'BACKTEST',
      engineVersion: 'test',
      modelVersion: 'test',
      configSha256: sha('c'),
      config: {},
      datasetSha256: sha('d'),
      numberConvention: 'test',
    },
  });
  return {
    providerId: provider.id,
    collectionId: collection.id,
    artifactId: artifact.id,
    competitionId: competition.id,
    seasonId: season.id,
    homeTeamId: home.id,
    awayTeamId: away.id,
    matchId: match.id,
    scheduleVersionId: schedule.id,
    operatorId: operator.id,
    manifestId: manifest.id,
  };
}

function snapshotData(s: Seed): Prisma.MarketSnapshotUncheckedCreateInput {
  return {
    matchId: s.matchId,
    operatorId: s.operatorId,
    market: 'MATCH_RESULT',
    declaredPhase: 'NONE',
    simultaneity: 'PROVIDER_GROUPED',
    sourceArtifactId: s.artifactId,
  };
}

function predictionData(
  s: Seed,
  overrides: Partial<Prisma.PredictionUncheckedCreateInput> = {},
): Prisma.PredictionUncheckedCreateInput {
  return {
    matchId: s.matchId,
    scheduleVersionId: s.scheduleVersionId,
    manifestId: s.manifestId,
    model: 'POISSON',
    scopeKey: 'L1',
    decisionAt: DECISION,
    lockAt: LOCK,
    matchResult: { create: { homeWin: 0.5, draw: 0.3, awayWin: 0.2 } },
    ...overrides,
  };
}

const prismaCode = (code: string) =>
  expect.objectContaining({ code }) as unknown as Error;

describe('Engine schema constraints (integration)', () => {
  let prisma: PrismaClient;
  let s: Seed;

  beforeAll(() => {
    prisma = createTestClient();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    s = await seed(prisma);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  describe('uniqueness', () => {
    it('rejects a duplicate artifact sha256', async () => {
      await expect(
        prisma.sourceArtifact.create({
          data: {
            sha256: sha('a'),
            providerId: s.providerId,
            mediaType: 'text/csv',
            byteSize: 10,
            collectedAt: T0,
          },
        }),
      ).rejects.toEqual(prismaCode('P2002'));
    });

    it('traces a re-collection of identical bytes without duplicating the artifact', async () => {
      const second = await prisma.sourceCollection.create({
        data: {
          providerId: s.providerId,
          kind: 'LOCAL_FILE_IMPORT',
          status: 'COMPLETED',
          toolVersion: 'test',
          startedAt: KICKOFF,
        },
      });
      await prisma.sourceArtifactCollection.create({
        data: {
          collectionId: second.id,
          artifactId: s.artifactId,
          collectedAt: KICKOFF,
          originalName: 'renamed.csv',
        },
      });
      expect(
        await prisma.sourceArtifactCollection.count({
          where: { artifactId: s.artifactId },
        }),
      ).toBe(2);
      await expect(
        prisma.sourceArtifactCollection.create({
          data: {
            collectionId: second.id,
            artifactId: s.artifactId,
            collectedAt: KICKOFF,
            originalName: 'again.csv',
          },
        }),
      ).rejects.toEqual(prismaCode('P2002'));
    });

    it('rejects a duplicate match natural key and allows a replay', async () => {
      const key = {
        seasonId: s.seasonId,
        stageCode: 'REGULAR_SEASON',
        homeTeamId: s.homeTeamId,
        awayTeamId: s.awayTeamId,
      };
      await expect(prisma.match.create({ data: key })).rejects.toEqual(
        prismaCode('P2002'),
      );
      await expect(
        prisma.match.create({
          data: { ...key, replaySequence: 1, replayOfMatchId: s.matchId },
        }),
      ).resolves.toBeDefined();
    });

    it('rejects a duplicate schedule version number', async () => {
      await expect(
        prisma.matchScheduleVersion.create({
          data: {
            matchId: s.matchId,
            version: 1,
            scheduledKickoffAt: KICKOFF,
            kickoffPrecision: 'EXACT_TIME',
            status: 'SCHEDULED',
            isConfirmed: true,
            isNeutralVenue: false,
            availableAt: T0,
            availabilityQuality: 'OBSERVED',
            sourceArtifactId: s.artifactId,
          },
        }),
      ).rejects.toEqual(prismaCode('P2002'));
    });

    it('rejects a duplicate prediction for the same variant and decision instant', async () => {
      await prisma.prediction.create({ data: predictionData(s) });
      await expect(
        prisma.prediction.create({ data: predictionData(s) }),
      ).rejects.toEqual(prismaCode('P2002'));
    });
  });

  describe('market snapshots', () => {
    it('rejects a duplicate snapshot', async () => {
      await prisma.marketSnapshot.create({ data: snapshotData(s) });
      await expect(
        prisma.marketSnapshot.create({ data: snapshotData(s) }),
      ).rejects.toEqual(prismaCode('P2002'));
    });

    it('rejects a duplicate outcome price within a snapshot', async () => {
      const snap = await prisma.marketSnapshot.create({
        data: snapshotData(s),
      });
      await prisma.marketOutcomePrice.create({
        data: { snapshotId: snap.id, outcome: 'HOME_WIN', decimalOdds: '2.1' },
      });
      await expect(
        prisma.marketOutcomePrice.create({
          data: {
            snapshotId: snap.id,
            outcome: 'HOME_WIN',
            decimalOdds: '2.2',
          },
        }),
      ).rejects.toEqual(prismaCode('P2002'));
    });

    it('rejects an outcome foreign to the snapshot market', async () => {
      const snap = await prisma.marketSnapshot.create({
        data: snapshotData(s),
      });
      await expect(
        prisma.marketOutcomePrice.create({
          data: { snapshotId: snap.id, outcome: 'OVER', decimalOdds: '1.9' },
        }),
      ).rejects.toThrow(/does not belong to market/);
    });

    it('requires quotedAt exactly for timestamped snapshots', async () => {
      await expect(
        prisma.marketSnapshot.create({
          data: { ...snapshotData(s), simultaneity: 'TIMESTAMPED' },
        }),
      ).rejects.toThrow(/MarketSnapshot_simultaneity_check/);
      await expect(
        prisma.marketSnapshot.create({
          data: { ...snapshotData(s), quotedAt: DECISION },
        }),
      ).rejects.toThrow(/MarketSnapshot_simultaneity_check/);
    });

    it('rejects odds not greater than 1', async () => {
      const snap = await prisma.marketSnapshot.create({
        data: snapshotData(s),
      });
      await expect(
        prisma.marketOutcomePrice.create({
          data: { snapshotId: snap.id, outcome: 'DRAW', decimalOdds: '1' },
        }),
      ).rejects.toThrow(/MarketOutcomePrice_decimalOdds_check/);
    });
  });

  describe('foreign keys', () => {
    const missing = '00000000-0000-4000-8000-000000000000';

    it('cannot publish a prediction without an existing match', async () => {
      // The BEFORE INSERT consistency trigger runs before the deferred-to-end-of-statement
      // foreign key check, so the missing match is reported as a schedule/match mismatch.
      await expect(
        prisma.prediction.create({
          data: predictionData(s, { matchId: missing }),
        }),
      ).rejects.toThrow(/belongs to another match/);
      expect(await prisma.prediction.count()).toBe(0);
    });

    it('enforces the prediction to match foreign key on its own', async () => {
      await prisma.$executeRawUnsafe(
        'ALTER TABLE "Prediction" DISABLE TRIGGER "Prediction_consistency"',
      );
      try {
        await expect(
          prisma.prediction.create({
            data: predictionData(s, { matchId: missing }),
          }),
        ).rejects.toEqual(prismaCode('P2003'));
      } finally {
        await prisma.$executeRawUnsafe(
          'ALTER TABLE "Prediction" ENABLE TRIGGER "Prediction_consistency"',
        );
      }
    });

    it('rejects a prediction whose schedule version belongs to another match', async () => {
      const other = await prisma.match.create({
        data: {
          seasonId: s.seasonId,
          stageCode: 'REGULAR_SEASON',
          homeTeamId: s.awayTeamId,
          awayTeamId: s.homeTeamId,
        },
      });
      await expect(
        prisma.prediction.create({
          data: predictionData(s, { matchId: other.id }),
        }),
      ).rejects.toThrow(/belongs to another match/);
    });

    it('rejects a prediction without any market probabilities', async () => {
      await expect(
        prisma.prediction.create({
          data: predictionData(s, { matchResult: undefined }),
        }),
      ).rejects.toThrow(/has no market probabilities/);
    });

    it('rejects a prediction at or after lockAt', async () => {
      await expect(
        prisma.prediction.create({
          data: predictionData(s, { decisionAt: LOCK }),
        }),
      ).rejects.toThrow(/Prediction_lock_check/);
    });

    it('rejects probabilities that do not sum to one', async () => {
      await expect(
        prisma.prediction.create({
          data: predictionData(s, {
            matchResult: { create: { homeWin: 0.5, draw: 0.3, awayWin: 0.3 } },
          }),
        }),
      ).rejects.toThrow(/PredictionMatchResult_probabilities_check/);
    });

    it('rejects a snapshot referencing a missing operator', async () => {
      await expect(
        prisma.marketSnapshot.create({
          data: { ...snapshotData(s), operatorId: missing },
        }),
      ).rejects.toEqual(prismaCode('P2003'));
    });
  });

  describe('onDelete: Restrict', () => {
    it('refuses to delete a team referenced by a match', async () => {
      await expect(
        prisma.team.delete({ where: { id: s.homeTeamId } }),
      ).rejects.toEqual(prismaCode('P2003'));
    });

    it('refuses to delete a season referenced by a match', async () => {
      await expect(
        prisma.season.delete({ where: { id: s.seasonId } }),
      ).rejects.toEqual(prismaCode('P2003'));
    });

    it('refuses to delete a match referenced by its history', async () => {
      await expect(
        prisma.match.delete({ where: { id: s.matchId } }),
      ).rejects.toEqual(prismaCode('P2003'));
    });
  });

  describe('immutable history', () => {
    it('rejects UPDATE and DELETE on a schedule version', async () => {
      await expect(
        prisma.matchScheduleVersion.update({
          where: { id: s.scheduleVersionId },
          data: { isConfirmed: false },
        }),
      ).rejects.toThrow(/immutable table/);
      await expect(
        prisma.matchScheduleVersion.delete({
          where: { id: s.scheduleVersionId },
        }),
      ).rejects.toThrow(/immutable table/);
    });

    it('rejects UPDATE on a published prediction', async () => {
      const p = await prisma.prediction.create({ data: predictionData(s) });
      await expect(
        prisma.prediction.update({
          where: { id: p.id },
          data: { scopeKey: 'tampered' },
        }),
      ).rejects.toThrow(/immutable table/);
    });

    it('rejects UPDATE on a source artifact', async () => {
      await expect(
        prisma.sourceArtifact.update({
          where: { id: s.artifactId },
          data: { byteSize: 11 },
        }),
      ).rejects.toThrow(/immutable table/);
    });
  });

  describe('source traceability', () => {
    it('rejects an artifact without a collection at its collectedAt', async () => {
      await expect(
        prisma.sourceArtifact.create({
          data: {
            sha256: sha('e'),
            providerId: s.providerId,
            mediaType: 'text/csv',
            byteSize: 1,
            collectedAt: T0,
          },
        }),
      ).rejects.toThrow(/has no collection at its collectedAt/);
    });

    it('rejects a collection instant before the first collection', async () => {
      const second = await prisma.sourceCollection.create({
        data: {
          providerId: s.providerId,
          kind: 'LOCAL_FILE_IMPORT',
          status: 'COMPLETED',
          toolVersion: 'test',
          startedAt: T0,
        },
      });
      await expect(
        prisma.sourceArtifactCollection.create({
          data: {
            collectionId: second.id,
            artifactId: s.artifactId,
            collectedAt: new Date('2024-07-01T00:00:00.000Z'),
            originalName: 'early.csv',
          },
        }),
      ).rejects.toThrow(/precedes the artifact first collection/);
    });
  });

  describe('identity mapping', () => {
    it('rejects overlapping validity periods for the same external id', async () => {
      const base = {
        providerId: s.providerId,
        entityType: 'TEAM' as const,
        externalId: 'EXT-1',
        teamId: s.homeTeamId,
        origin: 'SEED' as const,
      };
      await prisma.providerEntityMapping.create({
        data: { ...base, validFrom: T0 },
      });
      await expect(
        prisma.providerEntityMapping.create({
          data: { ...base, validFrom: KICKOFF },
        }),
      ).rejects.toThrow(/ProviderEntityMapping_no_overlap/);
    });

    it('rejects a mapping whose target does not match its entity type', async () => {
      await expect(
        prisma.providerEntityMapping.create({
          data: {
            providerId: s.providerId,
            entityType: 'COMPETITION',
            externalId: 'EXT-2',
            teamId: s.homeTeamId,
            validFrom: T0,
            origin: 'SEED',
          },
        }),
      ).rejects.toThrow(/ProviderEntityMapping_target_check/);
    });
  });

  describe('API-Football storage', () => {
    const source = () => ({
      sourceArtifactId: s.artifactId,
      availableAt: T0,
      availabilityQuality: 'ESTIMATED' as const,
    });
    const xg = (home: number, away: number) => ({
      ...source(),
      matchId: s.matchId,
      methodVersion: 'UNKNOWN',
      homeExpectedGoals: home,
      awayExpectedGoals: away,
    });

    it('stores one xG pair per match and artifact, never negative, never changed', async () => {
      const row = await prisma.matchExpectedGoals.create({ data: xg(1.25, 0) });
      await expect(
        prisma.matchExpectedGoals.create({ data: xg(1, 1) }),
      ).rejects.toThrow('Unique constraint');
      await expect(
        prisma.matchExpectedGoals.create({ data: xg(-1, 1) }),
      ).rejects.toThrow('MatchExpectedGoals_not_negative');
      await expect(
        prisma.matchExpectedGoals.update({
          where: { id: row.id },
          data: { homeExpectedGoals: 2 },
        }),
      ).rejects.toThrow('immutable');
    });

    it('keeps "no red card" apart from "not known", in regulation time', async () => {
      const data = { ...source(), matchId: s.matchId };
      await expect(
        prisma.matchDismissals.create({
          data: { ...data, homeFirstRedMinute: 95 },
        }),
      ).rejects.toThrow('MatchDismissals_minutes');
      const row = await prisma.matchDismissals.create({
        data: { ...data, awayFirstRedMinute: 55 },
      });
      expect(row.homeFirstRedMinute).toBeNull();
      await expect(
        prisma.matchDismissals.delete({ where: { id: row.id } }),
      ).rejects.toThrow('immutable');
    });

    it('stores cup calendars and their coverage, unchanged afterwards', async () => {
      const match = await prisma.match.findUniqueOrThrow({
        where: { id: s.matchId },
      });
      const common = {
        sourceArtifactId: s.artifactId,
        providerCompetitionId: '66',
        seasonLabel: '2024-2025',
      };
      const entry = await prisma.teamCalendarEntry.create({
        data: {
          ...common,
          teamId: match.homeTeamId,
          providerFixtureId: '1',
          kickoffAt: T0,
        },
      });
      const coverage = await prisma.calendarCoverage.create({
        data: { ...common, playedFixtures: 1, completeBefore: T0 },
      });
      await expect(
        prisma.teamCalendarEntry.delete({ where: { id: entry.id } }),
      ).rejects.toThrow('immutable');
      await expect(
        prisma.calendarCoverage.update({
          where: { id: coverage.id },
          data: { playedFixtures: 2 },
        }),
      ).rejects.toThrow('immutable');
    });
  });
});
