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
import { PrismaLeagueDataSource } from '../../src/infrastructure/persistence/prisma-backtest-store';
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
      now: async () => clock.now(),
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

describe('Champions League sync (integration, synthetic payloads)', () => {
  let prisma: PrismaClient;
  const clock = new StepClock();
  const source = new FakeFixtureSource();
  const ALPHA = t(901, 'Synthetic Alpha');
  const BETA = t(902, 'Synthetic Beta');
  const GAMMA = t(903, 'Synthetic Gamma');
  const cup = (
    id: number,
    startYear: number,
    stage: string,
    utc: string,
    h: { id: number; name: string },
    a: { id: number; name: string },
    score: Record<string, unknown>,
  ) => ({
    id,
    utcDate: utc,
    status: 'FINISHED',
    stage,
    season: {
      startDate: `${startYear}-09-17`,
      endDate: `${startYear + 1}-05-31`,
    },
    homeTeam: h,
    awayTeam: a,
    score,
  });
  const regular = (home: number, away: number) => ({
    duration: 'REGULAR',
    fullTime: { home, away },
  });
  const sync = (seasonStartYear: number, code = 'CL') =>
    syncFixtures({
      source,
      store: new PrismaHistoryStore(prisma),
      now: async () => clock.now(),
      targets: [{ providerCompetitionCode: code, seasonStartYear }],
    });
  const stored = async (externalId: string) => {
    const mapping = await prisma.providerEntityMapping.findFirst({
      where: { entityType: 'MATCH', externalId },
      include: {
        match: {
          include: {
            scheduleVersions: { orderBy: { version: 'asc' } },
            resultVersions: { orderBy: { version: 'asc' } },
          },
        },
      },
    });
    if (!mapping?.match) throw new Error(`Match ${externalId} not stored.`);
    return mapping.match;
  };
  const resolution = () =>
    createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock,
      providerCode: FOOTBALL_DATA_ORG,
    });

  const past = {
    matches: [
      cup(
        1,
        2024,
        'LAST_16',
        '2025-03-04T20:00:00Z',
        ALPHA,
        BETA,
        regular(2, 1),
      ),
      cup(2, 2024, 'LAST_16', '2025-03-12T20:00:00Z', BETA, ALPHA, {
        duration: 'PENALTY_SHOOTOUT',
        fullTime: { home: 3, away: 4 },
        regularTime: { home: 1, away: 0 },
        extraTime: { home: 0, away: 0 },
        penalties: { home: 2, away: 4 },
      }),
      cup(
        3,
        2024,
        'FINAL',
        '2025-05-31T19:00:00Z',
        ALPHA,
        GAMMA,
        regular(1, 0),
      ),
      cup(
        4,
        2024,
        'UNDECLARED',
        '2025-05-01T19:00:00Z',
        ALPHA,
        BETA,
        regular(0, 0),
      ),
    ],
  };

  beforeAll(async () => {
    prisma = createTestClient();
    await truncateAll(prisma);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('stores no match while a club is unresolved', async () => {
    source.payload = past;
    const b = (await sync(2024)).batches[0];
    expect(b.competitionCode).toBe('UCL');
    expect(b.queuedTeams).toBe(3);
    expect(b.skippedUnresolvedTeams).toBe(3);
    expect(await prisma.match.count()).toBe(0);
    await resolution().createTeam('901', 'synthetic');
    await resolution().createTeam('902', 'synthetic');
    const partial = (await sync(2024)).batches[0];
    expect(partial.matchesCreated).toBe(2);
    expect(partial.skippedUnresolvedTeams).toBe(1);
    await resolution().createTeam('903', 'synthetic');
    expect((await sync(2024)).batches[0].matchesCreated).toBe(1);
  });

  it('estimates availability of a past 90-minute result at kickoff + 150 min', async () => {
    const m = await stored('1');
    expect(m.scheduleVersions).toHaveLength(1);
    expect(m.scheduleVersions[0].availabilityQuality).toBe('ESTIMATED');
    expect(m.scheduleVersions[0].availableAt.toISOString()).toBe(
      '2025-02-25T20:00:00.000Z',
    );
    expect(m.resultVersions[0].resultAvailabilityQuality).toBe('ESTIMATED');
    expect(m.resultVersions[0].resultAvailableAt.toISOString()).toBe(
      '2025-03-04T22:30:00.000Z',
    );
  });

  it('keeps an extra-time match OBSERVED at collection, with its 90-minute score', async () => {
    const m = await stored('2');
    const r = m.resultVersions[0];
    expect([r.homeGoals, r.awayGoals]).toEqual([1, 0]);
    expect(r.resultAvailabilityQuality).toBe('OBSERVED');
    expect(r.resultAvailableAt.getUTCFullYear()).toBe(2026);
    // The schedule stays reconstructed, so the match remains an evaluation target.
    expect(m.scheduleVersions[0].availabilityQuality).toBe('ESTIMATED');
  });

  it('marks the final as neutral and refuses an undeclared stage', async () => {
    expect((await stored('3')).scheduleVersions[0].isNeutralVenue).toBe(true);
    expect((await stored('1')).scheduleVersions[0].isNeutralVenue).toBe(false);
    const b = (await sync(2024)).batches[0];
    expect(b.anomalies).toContainEqual({
      externalMatchId: '4',
      code: 'STAGE_NOT_IN_FORMAT',
      detail: 'UNDECLARED',
    });
    expect(b.matchesCreated + b.scheduleVersions + b.resultVersions).toBe(0);
  });

  it('records a later correction as OBSERVED, never as an estimate', async () => {
    source.payload = {
      matches: [
        cup(
          1,
          2024,
          'LAST_16',
          '2025-03-04T20:00:00Z',
          ALPHA,
          BETA,
          regular(2, 2),
        ),
      ],
    };
    const b = (await sync(2024)).batches[0];
    expect(b.resultCorrections).toBe(1);
    expect(b.estimatedResultVersions).toBe(0);
    const versions = (await stored('1')).resultVersions;
    expect(versions.map((v) => v.resultAvailabilityQuality)).toEqual([
      'ESTIMATED',
      'OBSERVED',
    ]);
  });

  it('never estimates 2026-2027, including matches unlocked by a later identity', async () => {
    const DELTA = t(904, 'Synthetic Delta');
    source.payload = {
      matches: [
        cup(
          11,
          2026,
          'LEAGUE_STAGE',
          '2026-09-16T19:00:00Z',
          ALPHA,
          BETA,
          regular(1, 1),
        ),
        cup(
          12,
          2026,
          'LEAGUE_STAGE',
          '2026-09-30T19:00:00Z',
          ALPHA,
          DELTA,
          regular(2, 0),
        ),
      ],
    };
    const first = (await sync(2026)).batches[0];
    expect(first.matchesCreated).toBe(1);
    const before = await stored('11');
    await resolution().createTeam('904', 'synthetic');
    const unlocked = (await sync(2026)).batches[0];
    expect(unlocked.matchesCreated).toBe(1);
    expect(unlocked.estimatedResultVersions).toBe(0);
    expect(await stored('11')).toEqual(before);
    for (const m of [before, await stored('12')]) {
      expect(m.scheduleVersions[0].availabilityQuality).toBe('OBSERVED');
      expect(m.resultVersions[0].resultAvailabilityQuality).toBe('OBSERVED');
    }
  });

  it('stores a context league with the same availability rule', async () => {
    source.payload = {
      matches: [
        cup(
          21,
          2025,
          'REGULAR_SEASON',
          '2025-09-20T19:00:00Z',
          ALPHA,
          BETA,
          regular(2, 1),
        ),
      ],
    };
    const past = (await sync(2025, 'PPL')).batches[0];
    expect([past.competitionCode, past.estimatedResultVersions]).toEqual([
      'PPL',
      1,
    ]);
    source.payload = {
      matches: [
        cup(
          22,
          2026,
          'REGULAR_SEASON',
          '2026-09-20T19:00:00Z',
          ALPHA,
          BETA,
          regular(0, 0),
        ),
      ],
    };
    const current = (await sync(2026, 'PPL')).batches[0];
    expect([current.matchesCreated, current.estimatedResultVersions]).toEqual([
      1, 0,
    ]);
  });

  it.each(['CL', 'PPL'])(
    'refuses a %s season without a declared format, and stores nothing',
    async (code) => {
      const before = await prisma.match.count();
      source.payload = {
        matches: [
          cup(
            31,
            2027,
            'REGULAR_SEASON',
            '2027-09-20T19:00:00Z',
            ALPHA,
            BETA,
            regular(0, 0),
          ),
        ],
      };
      const report = await sync(2027, code);
      expect(report.status).toBe('FAILED');
      expect(report.batches[0]).toMatchObject({
        failure: 'SEASON_NOT_DECLARED',
        anomalies: [{ code: 'SEASON_NOT_DECLARED' }],
      });
      expect(await prisma.match.count()).toBe(before);
    },
  );

  it('loads only the requested cup seasons, with the neutral flag', async () => {
    const { records } = await new PrismaLeagueDataSource(prisma).loadLeague(
      'UCL',
      ['2024-2025'],
    );
    expect(new Set(records.map((r) => r.seasonLabel))).toEqual(
      new Set(['2024-2025']),
    );
    expect(records.map((r) => r.schedule.isNeutralVenue).sort()).toEqual([
      false,
      false,
      true,
    ]);
  });
});
