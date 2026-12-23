import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import {
  FOOTBALL_DATA_ORG,
  syncFixtures,
} from '../../src/application/fixtures/sync-fixtures';
import { FOOTBALL_DATA_CO_UK } from '../../src/application/history/history-reference';
import { importHistory } from '../../src/application/history/import-history';
import { createIdentityResolution } from '../../src/application/history/resolve-identities';
import {
  FixtureBatch,
  FixtureSource,
} from '../../src/application/ports/fixture-source';
import { Instant, instantFromEpochMs } from '../../src/domain/shared/instant';
import { LocalFootballDataCoUkSource } from '../../src/infrastructure/football-data-co-uk/local-history-source';
import { mapMatchesPayload } from '../../src/infrastructure/football-data-org/match-mapper';
import { PrismaHistoryStore } from '../../src/infrastructure/persistence/prisma-history-store';
import { PrismaIdentityResolutionStore } from '../../src/infrastructure/persistence/prisma-identity-resolution-store';
import { createTestClient, truncateAll } from './engine-test-db';

const FIXTURES = join(__dirname, '../fixtures/football-data-co-uk/v1');

class StepClock {
  private t = Date.UTC(2026, 11, 22, 12);
  now(): Instant {
    this.t += 1000;
    return instantFromEpochMs(this.t);
  }
}

/**
 * Synthetic football-data.org payloads replaying the 2019-2020 synthetic CSV fixtures (same UTC
 * kickoffs and scores) with provider ids and longer names, plus live and future rows.
 */
class FakeFixtureSource implements FixtureSource {
  readonly providerCode = FOOTBALL_DATA_ORG;
  readonly toolVersion = 'fake-fdorg-v1';
  payload: unknown = null;
  async fetchSeason(code: string, season: number): Promise<FixtureBatch> {
    const body = Buffer.from(JSON.stringify(this.payload));
    return {
      requestPath: `/v4/competitions/${code}/matches?season=${season}&status=SYNTH`,
      sha256: createHash('sha256').update(body).digest('hex'),
      byteSize: body.byteLength,
      mediaType: 'application/json',
      httpStatus: 200,
      ...mapMatchesPayload(this.payload, 'REGULAR_SEASON'),
    };
  }
}

const season = { startDate: '2019-08-09', endDate: '2020-05-23' };
const t = (id: number, name: string) => ({ id, name });
const NORTH = t(101, 'Synth North FC');
const EAST = t(102, 'Synth East AC');
const WEST = t(103, 'Synth West SC');
const SOUTH = t(104, 'Synth South Olympique');
const finished = (
  id: number,
  utc: string,
  h: typeof NORTH,
  a: typeof NORTH,
  hg: number,
  ag: number,
) => ({
  id,
  utcDate: utc,
  status: 'FINISHED',
  stage: 'REGULAR_SEASON',
  season,
  homeTeam: h,
  awayTeam: a,
  score: { duration: 'REGULAR', fullTime: { home: hg, away: ag } },
});

describe('football-data.org fixture sync (integration, synthetic payloads)', () => {
  let prisma: PrismaClient;
  const clock = new StepClock();
  const source = new FakeFixtureSource();
  const sync = () =>
    syncFixtures({
      source,
      store: new PrismaHistoryStore(prisma),
      clock,
      targets: [{ providerCompetitionCode: 'FL1', seasonStartYear: 2019 }],
      minAgreeingMatches: 1,
    });

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
    const deps = {
      source: new LocalFootballDataCoUkSource(FIXTURES),
      store: new PrismaHistoryStore(prisma),
      clock,
    };
    await importHistory(deps);
    await createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock,
      providerCode: FOOTBALL_DATA_CO_UK,
    }).createAllWithoutCandidates({
      confirm: true,
      note: 'synthetic CSV teams',
    });
    await importHistory(deps);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('queues provider teams with exact-evidence candidates, stores nothing before resolution, drops live rows', async () => {
    // CSV v1 1920: 09/08/2019 19:45 London (18:45Z) North 3-0 East; 10/08/2019 16:00 (15:00Z) West 1-1 South.
    source.payload = {
      matches: [
        finished(9001, '2019-08-09T18:45:00Z', NORTH, EAST, 3, 0),
        finished(9002, '2019-08-10T15:00:00Z', WEST, SOUTH, 1, 1),
        {
          ...finished(9003, '2019-08-17T15:00:00Z', NORTH, WEST, 0, 0),
          status: 'IN_PLAY',
        },
      ],
    };
    const r = await sync();
    const b = r.batches[0];
    expect(b.competitionCode).toBe('L1');
    expect(b.season).toBe('2019-2020');
    expect(b.queuedTeams).toBe(4);
    expect(b.teamCandidatesProposed).toBe(4);
    expect(b.skippedUnresolvedTeams).toBeGreaterThan(0);
    expect(b.anomalies.map((a) => a.code)).toContain('LIVE_STATUS_DROPPED');
    expect(
      await prisma.providerEntityMapping.count({
        where: { entityType: 'MATCH' },
      }),
    ).toBe(0);
    const queued = await prisma.identityResolutionQueue.findMany({
      where: { provider: { code: FOOTBALL_DATA_ORG }, status: 'PENDING' },
    });
    expect(
      queued.every(
        (q) => Array.isArray(q.candidates) && q.candidates.length === 1,
      ),
    ).toBe(true);
  });

  it('after explicit acceptance, links matches to the CSV ones and adds only real changes', async () => {
    const accepted = await createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock,
      providerCode: FOOTBALL_DATA_ORG,
    }).acceptUniqueCandidates({
      confirm: true,
      note: 'synthetic exact evidence',
    });
    expect(accepted.mapped).toHaveLength(4);

    const matchesBefore = await prisma.match.count();
    const r = await sync();
    const b = r.batches[0];
    expect(b.matchesCreated).toBe(0);
    expect(b.skippedUnresolvedTeams).toBe(0);
    // Same UTC kickoff as the CSV (London assumption) and same score: no new version.
    expect(b.kickoffChanges).toBe(0);
    expect(b.resultCorrections).toBe(0);
    expect(await prisma.match.count()).toBe(matchesBefore);
    expect(
      await prisma.providerEntityMapping.count({
        where: { entityType: 'MATCH' },
      }),
    ).toBe(2);
    // The provider confirms the CSV schedule (OBSERVED) only when it differs; nothing is rewritten.
    const live = await prisma.matchScheduleVersion.count({
      where: { sourceArtifact: { provider: { code: FOOTBALL_DATA_ORG } } },
    });
    expect(live).toBe(b.scheduleVersions);
  });

  it('records a kickoff change and a new fixture as observed versions; re-sync is idempotent', async () => {
    source.payload = {
      matches: [
        finished(9001, '2019-08-09T18:45:00Z', NORTH, EAST, 3, 0),
        finished(9002, '2019-08-10T15:00:00Z', WEST, SOUTH, 1, 1),
        {
          id: 9004,
          utcDate: '2020-02-01T20:00:00Z',
          status: 'TIMED',
          stage: 'REGULAR_SEASON',
          season,
          homeTeam: SOUTH,
          awayTeam: NORTH,
          score: { duration: 'REGULAR', fullTime: { home: null, away: null } },
        },
      ],
    };
    const first = (await sync()).batches[0];
    expect(first.matchesCreated).toBe(1);
    const created = await prisma.providerEntityMapping.findFirst({
      where: { entityType: 'MATCH', externalId: '9004' },
      select: {
        match: { select: { scheduleVersions: true, resultVersions: true } },
      },
    });
    expect(created?.match?.scheduleVersions).toHaveLength(1);
    expect(created?.match?.scheduleVersions[0].availabilityQuality).toBe(
      'OBSERVED',
    );
    expect(created?.match?.scheduleVersions[0].isConfirmed).toBe(true);
    expect(created?.match?.resultVersions).toHaveLength(0);

    source.payload = {
      matches: [
        finished(9001, '2019-08-09T18:45:00Z', NORTH, EAST, 3, 0),
        finished(9002, '2019-08-10T15:00:00Z', WEST, SOUTH, 1, 1),
        {
          id: 9004,
          utcDate: '2020-02-02T16:00:00Z',
          status: 'TIMED',
          stage: 'REGULAR_SEASON',
          season,
          homeTeam: SOUTH,
          awayTeam: NORTH,
          score: { duration: 'REGULAR', fullTime: { home: null, away: null } },
        },
      ],
    };
    const moved = (await sync()).batches[0];
    expect(moved.kickoffChanges).toBe(1);
    expect(moved.scheduleVersions).toBe(1);
    const again = (await sync()).batches[0];
    expect(again.artifactIsNew).toBe(false);
    expect(
      again.scheduleVersions + again.resultVersions + again.matchesCreated,
    ).toBe(0);
  });
});
