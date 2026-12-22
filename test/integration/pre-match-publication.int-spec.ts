import { PrismaClient } from '.prisma/engine-client';
import { PublicationRequest } from '../../src/application/ports/publication-store';
import { Instant, instantFromEpochMs } from '../../src/domain/shared/instant';
import { PublicationPolicy } from '../../src/domain/temporal/publication';
import { PrismaPublicationStore } from '../../src/infrastructure/persistence/prisma-publication-store';
import { createTestClient, truncateAll } from './engine-test-db';

// Synthetic data only. Kickoffs are placed relative to the DATABASE clock, which is the clock
// that decides publication.
const sha = (c: string): string => c.repeat(64);
const MINUTE = 60_000;
const policy: PublicationPolicy = {
  lockBeforeKickoffMinutes: 5,
  maxTaskDelayMinutes: 10,
};
const probabilities = {
  homeWin: 0.5,
  draw: 0.3,
  awayWin: 0.2,
  over25: 0.55,
  under25: 0.45,
  bttsYes: 0.6,
  bttsNo: 0.4,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Pre-match atomic publication (integration)', () => {
  let prisma: PrismaClient;
  let store: PrismaPublicationStore;
  let ids: {
    artifactId: string;
    secondArtifactId: string;
    seasonId: string;
    manifestId: string;
    backtestManifestId: string;
  };
  let teamCounter = 0;

  const dbNow = async (): Promise<number> => {
    const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS "now"`;
    return now.getTime();
  };

  async function newMatch(kickoffMs: number) {
    teamCounter += 1;
    const home = await prisma.team.create({
      data: { name: `Synth Home ${teamCounter}` },
    });
    const away = await prisma.team.create({
      data: { name: `Synth Away ${teamCounter}` },
    });
    const match = await prisma.match.create({
      data: {
        seasonId: ids.seasonId,
        stageCode: 'REGULAR_SEASON',
        homeTeamId: home.id,
        awayTeamId: away.id,
      },
    });
    const v1 = await addVersion(match.id, 1, kickoffMs);
    return { matchId: match.id, v1 };
  }

  async function addVersion(
    matchId: string,
    version: number,
    kickoffMs: number,
    client: Pick<PrismaClient, 'matchScheduleVersion'> = prisma,
  ): Promise<string> {
    const v = await client.matchScheduleVersion.create({
      data: {
        matchId,
        version,
        scheduledKickoffAt: new Date(kickoffMs),
        kickoffPrecision: 'EXACT_TIME',
        status: 'SCHEDULED',
        isConfirmed: true,
        isNeutralVenue: false,
        availableAt: new Date(kickoffMs - 7 * 24 * 60 * MINUTE),
        availabilityQuality: 'OBSERVED',
        // One version per artifact and match (schema invariant): v2 comes from a later artifact.
        sourceArtifactId: version === 1 ? ids.artifactId : ids.secondArtifactId,
      },
    });
    return v.id;
  }

  const request = (
    matchId: string,
    scheduleVersionId: string,
    decisionAt: number,
  ): PublicationRequest => ({
    manifestId: ids.manifestId,
    matchId,
    scheduleVersionId,
    model: 'POISSON',
    scopeKey: 'competition=L1',
    decisionAt: instantFromEpochMs(decisionAt) as Instant,
    probabilities,
  });

  beforeAll(async () => {
    prisma = createTestClient();
    store = new PrismaPublicationStore(prisma);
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
        startedAt: new Date('2026-01-01T00:00:00Z'),
      },
    });
    const collectedAt = new Date('2026-01-01T00:00:00Z');
    const artifact = await prisma.sourceArtifact.create({
      data: {
        sha256: sha('e'),
        providerId: provider.id,
        mediaType: 'application/json',
        byteSize: 2,
        collectedAt,
        collections: {
          create: {
            collectionId: collection.id,
            collectedAt,
            originalName: 'synthetic.json',
          },
        },
      },
    });
    const secondArtifact = await prisma.sourceArtifact.create({
      data: {
        sha256: sha('9'),
        providerId: provider.id,
        mediaType: 'application/json',
        byteSize: 3,
        collectedAt,
        collections: {
          create: {
            collectionId: collection.id,
            collectedAt,
            originalName: 'synthetic-update.json',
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
        label: '2026-2027',
        startsOn: new Date('2026-07-01'),
        endsOn: new Date('2027-06-30'),
      },
    });
    const manifest = (runKind: 'PRE_MATCH' | 'BACKTEST', c: string) =>
      prisma.experimentManifest.create({
        data: {
          manifestSha256: sha(c),
          runKind,
          engineVersion: 'test',
          modelVersion: 'test',
          configSha256: sha('c'),
          config: {},
          datasetSha256: sha('d'),
          numberConvention: 'test',
        },
      });
    ids = {
      artifactId: artifact.id,
      secondArtifactId: secondArtifact.id,
      seasonId: season.id,
      manifestId: (await manifest('PRE_MATCH', 'f')).id,
      backtestManifestId: (await manifest('BACKTEST', 'b')).id,
    };
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('publishes before lockAt with lockAt = kickoff - 5 min', async () => {
    const now = await dbNow();
    const kickoff = now + 60 * MINUTE;
    const { matchId, v1 } = await newMatch(kickoff);
    const r = await store.publish(request(matchId, v1, now), policy);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.lockAt).toBe(kickoff - 5 * MINUTE);
    const stored = await prisma.prediction.findUniqueOrThrow({
      where: { id: r.value.predictionId },
      include: { matchResult: true, overUnder25: true, btts: true },
    });
    expect(stored.lockAt.getTime()).toBe(kickoff - 5 * MINUTE);
    expect(stored.overUnder25?.over).toBe(0.55);
  });

  it('lets exactly one of several identical concurrent publications through', async () => {
    const now = await dbNow();
    const { matchId, v1 } = await newMatch(now + 60 * MINUTE);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        store.publish(request(matchId, v1, now), policy),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(
      results.filter((r) => !r.ok).map((r) => (r.ok ? null : r.error)),
    ).toEqual(Array(4).fill('ALREADY_PUBLISHED'));
    expect(await prisma.prediction.count({ where: { matchId } })).toBe(1);
  });

  it('serializes with a concurrent schedule change and rejects the obsolete version', async () => {
    const now = await dbNow();
    const kickoff = now + 60 * MINUTE;
    const { matchId, v1 } = await newMatch(kickoff);
    let scheduleCommittedAt = 0;
    const scheduleChange = prisma.$transaction(async (tx) => {
      await addVersion(matchId, 2, kickoff + 30 * MINUTE, tx);
      await sleep(600); // holds the Match row lock taken by the schedule trigger
      scheduleCommittedAt = Date.now();
    });
    await sleep(150);
    const publication = store.publish(request(matchId, v1, now), policy);
    const [, r] = await Promise.all([scheduleChange, publication]);
    const publishedAt = Date.now();
    expect(r).toEqual({ ok: false, error: 'STALE_SCHEDULE' });
    expect(publishedAt).toBeGreaterThanOrEqual(scheduleCommittedAt);
    expect(await prisma.prediction.count({ where: { matchId } })).toBe(0);
  });

  it('rejects a computation that crosses the closing instant', async () => {
    const now = await dbNow();
    // lockAt is 1.5 s away on the database clock.
    const { matchId, v1 } = await newMatch(now + 5 * MINUTE + 1_500);
    await sleep(2_000);
    const r = await store.publish(request(matchId, v1, now), policy);
    expect(r).toEqual({ ok: false, error: 'LOCKED' });
    expect(await prisma.prediction.count({ where: { matchId } })).toBe(0);
  });

  it('rejects a delayed task and a decision ahead of the database clock', async () => {
    const now = await dbNow();
    const { matchId, v1 } = await newMatch(now + 120 * MINUTE);
    expect(
      await store.publish(request(matchId, v1, now - 11 * MINUTE), policy),
    ).toEqual({ ok: false, error: 'STALE_TASK' });
    expect(
      await store.publish(request(matchId, v1, now + 10 * MINUTE), policy),
    ).toEqual({ ok: false, error: 'DECISION_IN_FUTURE' });
  });

  describe('database guard (defence in depth, bypassing the application check)', () => {
    const direct = (
      matchId: string,
      scheduleVersionId: string,
      decisionAt: number,
      lockAt: number,
      manifestId = ids.manifestId,
    ) =>
      prisma.prediction.create({
        data: {
          matchId,
          scheduleVersionId,
          manifestId,
          model: 'POISSON',
          scopeKey: 'direct',
          decisionAt: new Date(decisionAt),
          lockAt: new Date(lockAt),
          matchResult: { create: { homeWin: 0.5, draw: 0.3, awayWin: 0.2 } },
        },
      });

    it('rejects a PRE_MATCH insert at or after lockAt', async () => {
      const now = await dbNow();
      const { matchId, v1 } = await newMatch(now + 4 * MINUTE);
      await expect(
        direct(matchId, v1, now - 2 * MINUTE, now - MINUTE),
      ).rejects.toThrow(/at or after lockAt/);
    });

    it('rejects a PRE_MATCH insert on a stale schedule version', async () => {
      const now = await dbNow();
      const kickoff = now + 60 * MINUTE;
      const { matchId, v1 } = await newMatch(kickoff);
      await addVersion(matchId, 2, kickoff);
      await expect(
        direct(matchId, v1, now, kickoff - 5 * MINUTE),
      ).rejects.toThrow(/stale schedule version/);
    });

    it('rejects a PRE_MATCH lockAt after kickoff', async () => {
      const now = await dbNow();
      const kickoff = now + 60 * MINUTE;
      const { matchId, v1 } = await newMatch(kickoff);
      await expect(direct(matchId, v1, now, kickoff + MINUTE)).rejects.toThrow(
        /lockAt after kickoff/,
      );
    });

    it('leaves BACKTEST manifests (historical decisions) unaffected', async () => {
      const now = await dbNow();
      const kickoff = now - 24 * 60 * MINUTE;
      const { matchId, v1 } = await newMatch(kickoff);
      await expect(
        direct(
          matchId,
          v1,
          kickoff - 10 * MINUTE,
          kickoff - 5 * MINUTE,
          ids.backtestManifestId,
        ),
      ).resolves.toBeDefined();
    });
  });
});
