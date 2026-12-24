import { PrismaClient } from '.prisma/engine-client';
import {
  FOOTBALL_DATA_ORG,
  syncFixtures,
} from '../../src/application/fixtures/sync-fixtures';
import {
  FixtureBatch,
  FixtureSource,
} from '../../src/application/ports/fixture-source';
import { createIdentityResolution } from '../../src/application/history/resolve-identities';
import { SystemClock } from '../../src/infrastructure/clock/system-clock';
import {
  ApiRequest,
  ApiResponse,
  FootballDataOrgClient,
} from '../../src/infrastructure/football-data-org/api-client';
import { FootballDataOrgFixtureSource } from '../../src/infrastructure/football-data-org/fixture-source';
import { databaseNow } from '../../src/infrastructure/persistence/database-now';
import { PrismaHistoryStore } from '../../src/infrastructure/persistence/prisma-history-store';
import { PrismaIdentityResolutionStore } from '../../src/infrastructure/persistence/prisma-identity-resolution-store';
import { createTestClient, truncateAll } from './engine-test-db';

const match = (id: number, stage = 'REGULAR_SEASON') => ({
  id,
  utcDate: '2027-02-06T20:00:00Z',
  status: 'TIMED',
  stage,
  season: { startDate: '2026-08-14', endDate: '2027-05-23' },
  homeTeam: { id: id * 10 + 1, name: `Synthetic Home ${id}` },
  awayTeam: { id: id * 10 + 2, name: `Synthetic Away ${id}` },
  score: { duration: 'REGULAR', fullTime: { home: null, away: null } },
});

type Reply = { status: number; body: string } | Error;
const good = (id: number, stage?: string): Reply => ({
  status: 200,
  body: JSON.stringify({ matches: [match(id, stage)] }),
});

/** Real fixture source and mapper over synthetic HTTP replies, one per competition code. */
function sourceOf(replies: Record<string, Reply>): FixtureSource {
  const client = {
    get: (request: ApiRequest): Promise<ApiResponse> => {
      const reply = replies[request.code];
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve({
        url: `/v4/competitions/${request.code}/matches?season=2026`,
        status: reply.status,
        body: Buffer.from(reply.body),
      });
    },
  };
  return new FootballDataOrgFixtureSource(
    client as unknown as FootballDataOrgClient,
  );
}

describe('fixture sync, fail closed (integration, synthetic replies)', () => {
  let prisma: PrismaClient;
  const run = (source: FixtureSource, codes: string[]) =>
    syncFixtures({
      source,
      store: new PrismaHistoryStore(prisma),
      now: () => databaseNow(prisma),
      targets: codes.map((providerCompetitionCode) => ({
        providerCompetitionCode,
        seasonStartYear: 2026,
      })),
    });
  const storedStatus = async (id: string) =>
    (await prisma.sourceCollection.findUniqueOrThrow({ where: { id } })).status;

  beforeEach(async () => {
    prisma ??= createTestClient();
    await truncateAll(prisma);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it.each<[string, string, Reply]>([
    ['HTTP_ERROR', 'server error', { status: 500, body: '{}' }],
    ['HTTP_ERROR', 'forbidden', { status: 403, body: '{}' }],
    ['HTTP_ERROR', 'repeated rate limit', { status: 429, body: '{}' }],
    ['INVALID_JSON', 'unreadable body', { status: 200, body: '<html>' }],
    ['INVALID_PAYLOAD', 'unexpected shape', { status: 200, body: '{}' }],
    ['NO_SEASON', 'no match', { status: 200, body: '{"matches":[]}' }],
    ['FETCH_ERROR', 'no response', new Error('fetch failed')],
  ])(
    '%s (%s): collection FAILED, the next target is still stored',
    async (failure, _label, reply) => {
      const r = await run(sourceOf({ FL1: reply, PD: good(1) }), ['FL1', 'PD']);
      expect(r.status).toBe('FAILED');
      expect(await storedStatus(r.collectionId)).toBe('FAILED');
      expect(r.batches.map((b) => b.failure)).toEqual([failure, null]);
      expect(r.batches[0].anomalies.map((a) => a.code)).toEqual([failure]);
      expect(
        await prisma.sourceArtifactCollection.count({
          where: { collectionId: r.collectionId },
        }),
      ).toBe(1);
    },
  );

  it('fails on an unresolved competition', async () => {
    const base = sourceOf({ PD: good(1) });
    const renamed: FixtureSource = {
      providerCode: base.providerCode,
      toolVersion: base.toolVersion,
      fetchSeason: (_code: string, year: number): Promise<FixtureBatch> =>
        base.fetchSeason('PD', year),
    };
    const r = await run(renamed, ['UNKNOWN', 'PD']);
    expect(r.batches.map((b) => b.failure)).toEqual([
      'COMPETITION_UNRESOLVED',
      null,
    ]);
    expect(await storedStatus(r.collectionId)).toBe('FAILED');
  });

  it('fails on a single stage outside the declared format', async () => {
    const reply: Reply = {
      status: 200,
      body: JSON.stringify({
        matches: [match(1, 'LEAGUE_STAGE'), match(2, 'UNDECLARED')],
      }),
    };
    const r = await run(sourceOf({ CL: reply }), ['CL']);
    expect(r.batches[0].failure).toBe('STAGE_NOT_IN_FORMAT');
    expect(await storedStatus(r.collectionId)).toBe('FAILED');
  });

  it('keeps the valid matches of a FAILED collection', async () => {
    const resolution = createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock: new SystemClock(),
      providerCode: FOOTBALL_DATA_ORG,
    });
    const source = sourceOf({
      FL1: { status: 500, body: '' },
      PD: good(1),
    });
    await run(source, ['PD']);
    await resolution.createTeam('11', 'synthetic');
    await resolution.createTeam('12', 'synthetic');
    const r = await run(source, ['FL1', 'PD']);
    expect(r.status).toBe('FAILED');
    expect(await prisma.match.count()).toBe(1);
  });

  it('stays COMPLETED when only teams are unresolved', async () => {
    const r = await run(sourceOf({ PD: good(1) }), ['PD']);
    expect(r.batches[0].skippedUnresolvedTeams).toBe(1);
    expect(r.status).toBe('COMPLETED');
    expect(await storedStatus(r.collectionId)).toBe('COMPLETED');
  });

  it('stays COMPLETED when a live match is dropped', async () => {
    const reply: Reply = {
      status: 200,
      body: JSON.stringify({
        matches: [{ ...match(1), status: 'IN_PLAY' }, match(2)],
      }),
    };
    const r = await run(sourceOf({ PD: reply }), ['PD']);
    expect(r.batches[0].anomalies.map((a) => a.code)).toEqual([
      'LIVE_STATUS_DROPPED',
    ]);
    expect(r.status).toBe('COMPLETED');
  });
});
