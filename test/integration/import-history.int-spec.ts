import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { buildCoverageReport } from '../../src/application/history/coverage-report';
import { FOOTBALL_DATA_CO_UK } from '../../src/application/history/history-reference';
import {
  importHistory,
  ImportHistoryReport,
} from '../../src/application/history/import-history';
import { createIdentityResolution } from '../../src/application/history/resolve-identities';
import { Clock } from '../../src/application/ports/clock';
import { normalizeName } from '../../src/domain/identity/identity-resolution';
import { Instant, instantFromEpochMs } from '../../src/domain/shared/instant';
import { LocalFootballDataCoUkSource } from '../../src/infrastructure/football-data-co-uk/local-history-source';
import { PrismaMarketDataSource } from '../../src/infrastructure/persistence/prisma-backtest-store';
import { PrismaHistoryStore } from '../../src/infrastructure/persistence/prisma-history-store';
import { PrismaIdentityResolutionStore } from '../../src/infrastructure/persistence/prisma-identity-resolution-store';
import { createTestClient, truncateAll } from './engine-test-db';

// Synthetic fixtures only (no real provider data).
const FIXTURES = join(__dirname, '..', 'fixtures', 'football-data-co-uk');

class StepClock implements Clock {
  private t = Date.UTC(2026, 11, 22, 9, 0, 0);
  now(): Instant {
    this.t += 1000;
    return instantFromEpochMs(this.t);
  }
}

describe('history import (integration, synthetic fixtures)', () => {
  let prisma: PrismaClient;
  let clock: StepClock;

  const runImport = (version: 'v1' | 'v2'): Promise<ImportHistoryReport> =>
    importHistory({
      source: new LocalFootballDataCoUkSource(join(FIXTURES, version)),
      store: new PrismaHistoryStore(prisma),
      clock,
    });

  const resolution = () =>
    createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock,
      providerCode: FOOTBALL_DATA_CO_UK,
    });

  const counts = async () => ({
    artifacts: await prisma.sourceArtifact.count(),
    links: await prisma.sourceArtifactCollection.count(),
    matches: await prisma.match.count(),
    schedules: await prisma.matchScheduleVersion.count(),
    results: await prisma.matchResultVersion.count(),
    eligibility: await prisma.matchEligibilityVersion.count(),
    snapshots: await prisma.marketSnapshot.count(),
    prices: await prisma.marketOutcomePrice.count(),
    queue: await prisma.identityResolutionQueue.count(),
  });

  const createAllTeams = () =>
    resolution().createAllWithoutCandidates({
      confirm: true,
      note: 'synthetic fixture teams',
    });

  beforeAll(() => {
    prisma = createTestClient();
  });
  beforeEach(async () => {
    await truncateAll(prisma);
    clock = new StepClock();
  });
  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('queues unknown team names and imports nothing for them, without fuzzy joins', async () => {
    const report = await runImport('v1');
    const pending = await prisma.identityResolutionQueue.findMany({
      orderBy: { externalId: 'asc' },
    });
    expect([...new Set(pending.map((p) => p.externalId))]).toEqual([
      'Synth East',
      'Synth North',
      'Synth South',
      'Synth West',
    ]);
    expect(pending.every((p) => p.status === 'PENDING')).toBe(true);
    expect(await prisma.match.count()).toBe(0);
    expect(report.files.every((f) => f.rowsImported === 0)).toBe(true);
    expect(report.files.map((f) => f.rowsSkippedUnresolvedIdentity)).toEqual([
      2, 2,
    ]);
  });

  it('imports after explicit resolution, with seasons, precision and provider-grouped odds', async () => {
    await runImport('v1');
    const created = await createAllTeams();
    expect(created.created).toHaveLength(4);
    const report = await runImport('v1');

    expect(report.files.map((f) => [f.season, f.rowsImported])).toEqual([
      ['2018-2019', 2],
      ['2019-2020', 2],
    ]);
    const schedules = await prisma.matchScheduleVersion.findMany({
      include: { match: { include: { season: true } } },
      orderBy: { scheduledKickoffAt: 'asc' },
    });
    expect(
      schedules.map((s) => [
        s.match.season.label,
        s.kickoffPrecision,
        s.scheduledKickoffAt.toISOString(),
        s.availabilityQuality,
      ]),
    ).toEqual([
      ['2018-2019', 'DATE_ONLY', '2018-08-10T00:00:00.000Z', 'ESTIMATED'],
      ['2018-2019', 'DATE_ONLY', '2018-08-11T00:00:00.000Z', 'ESTIMATED'],
      // 19:45 and 16:00 Europe/London (BST, assumed) -> UTC
      ['2019-2020', 'EXACT_TIME', '2019-08-09T18:45:00.000Z', 'ESTIMATED'],
      ['2019-2020', 'EXACT_TIME', '2019-08-10T15:00:00.000Z', 'ESTIMATED'],
    ]);

    const results = await prisma.matchResultVersion.findMany({
      orderBy: { resultAvailableAt: 'asc' },
    });
    expect(
      results.map((r) => [
        r.resultAvailableAt.toISOString(),
        r.resultAvailabilityQuality,
      ]),
    ).toEqual([
      ['2018-08-11T06:00:00.000Z', 'ESTIMATED'],
      ['2018-08-12T06:00:00.000Z', 'ESTIMATED'],
      ['2019-08-09T21:15:00.000Z', 'ESTIMATED'],
      ['2019-08-10T17:30:00.000Z', 'ESTIMATED'],
    ]);

    const snapshots = await prisma.marketSnapshot.findMany({
      include: { operator: true, prices: true },
    });
    expect(snapshots.every((s) => s.simultaneity === 'PROVIDER_GROUPED')).toBe(
      true,
    );
    expect(snapshots.every((s) => s.quotedAt === null)).toBe(true);
    // Row 2 of 2018-2019 has no Pinnacle opening home price: no Pinnacle PRE_CLOSING snapshot,
    // no substitution from another operator, and the anomaly is reported.
    const pinnaclePre = snapshots.filter(
      (s) =>
        s.operator.code === 'PINNACLE' && s.declaredPhase === 'PRE_CLOSING',
    );
    expect(pinnaclePre).toHaveLength(1);
    expect(
      report.files[0].anomalies.some((a) => a.code === 'INCOMPLETE_MARKET'),
    ).toBe(true);
    expect(
      snapshots.some((s) => s.operator.code === 'MARKET_AVERAGE_BETBRAIN'),
    ).toBe(true);
    expect(snapshots.some((s) => s.operator.code === 'MARKET_AVERAGE')).toBe(
      true,
    );

    const eligibility = await prisma.matchEligibilityVersion.findMany();
    expect(eligibility).toHaveLength(4);
    expect(eligibility.every((e) => e.reason === 'REGULAR_RESULT')).toBe(true);
  });

  it('is idempotent: a second import of identical bytes only adds a collection link', async () => {
    await runImport('v1');
    await createAllTeams();
    await runImport('v1');
    const before = await counts();
    const again = await runImport('v1');
    const after = await counts();

    expect(again.files.every((f) => !f.artifactIsNew)).toBe(true);
    expect(again.files.every((f) => f.scheduleVersions === 0)).toBe(true);
    expect(again.files.every((f) => f.resultVersions === 0)).toBe(true);
    expect(again.files.every((f) => f.snapshots === 0)).toBe(true);
    expect(after).toEqual({ ...before, links: before.links + 2 });
  });

  it('keeps the odds of another provider out of backtests, imports and coverage', async () => {
    await runImport('v1');
    await createAllTeams();
    await runImport('v1');
    const store = new PrismaHistoryStore(prisma);
    const market = new PrismaMarketDataSource(prisma);
    const before = {
      quotes: await market.loadMarketQuotes('L1'),
      coverage: await store.readCoverageFacts(),
    };
    expect(before.quotes.size).toBeGreaterThan(0);

    // The same matches, operators, markets and phases, at other prices.
    const provider = await prisma.provider.create({
      data: { code: 'OTHER_ODDS', name: 'Synthetic odds provider' },
    });
    const collectedAt = new Date(clock.now());
    const collection = await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind: 'API_SYNC',
        status: 'COMPLETED',
        toolVersion: 'test',
        startedAt: collectedAt,
        completedAt: collectedAt,
      },
    });
    const artifact = await prisma.sourceArtifact.create({
      data: {
        providerId: provider.id,
        sha256: 'f'.repeat(64),
        byteSize: 1,
        mediaType: 'application/json',
        collectedAt,
        collections: {
          create: {
            collectionId: collection.id,
            originalName: 'odds',
            collectedAt,
          },
        },
      },
    });
    const csv = await prisma.marketSnapshot.findMany({
      include: { prices: true },
    });
    for (const s of csv)
      await prisma.marketSnapshot.create({
        data: {
          matchId: s.matchId,
          operatorId: s.operatorId,
          market: s.market,
          declaredPhase: s.declaredPhase,
          simultaneity: 'PROVIDER_GROUPED',
          sourceArtifactId: artifact.id,
          prices: {
            create: s.prices.map((p) => ({
              outcome: p.outcome,
              decimalOdds: 50,
            })),
          },
        },
      });

    expect(await market.loadMarketQuotes('L1')).toEqual(before.quotes);
    expect(await store.readCoverageFacts()).toEqual(before.coverage);
    // The v2 file changes one closing price: exactly the same writes as without the other odds.
    const [f1819, f1920] = (await runImport('v2')).files;
    expect([f1819.snapshots, f1920.snapshots]).toEqual([0, 1]);
  });

  it('a modified file creates a new artifact and versions only for changed rows', async () => {
    await runImport('v1');
    await createAllTeams();
    await runImport('v1');
    const before = await counts();
    const report = await runImport('v2');
    const after = await counts();

    const [f1819, f1920] = report.files;
    // 2018-2019 bytes unchanged.
    expect(f1819.artifactIsNew).toBe(false);
    expect(
      f1819.resultVersions + f1819.scheduleVersions + f1819.snapshots,
    ).toBe(0);
    // 2019-2020: one changed score, one changed closing price, one new row with an unknown team.
    expect(f1920.artifactIsNew).toBe(true);
    expect(f1920.resultVersions).toBe(1);
    expect(f1920.eligibilityVersions).toBe(1);
    expect(f1920.scheduleVersions).toBe(0);
    expect(f1920.snapshots).toBe(1);
    expect(f1920.rowsSkippedUnresolvedIdentity).toBe(1);
    expect(f1920.queuedIdentities).toBe(1);
    expect(after.artifacts).toBe(before.artifacts + 1);
    expect(after.results).toBe(before.results + 1);
    expect(after.matches).toBe(before.matches);

    const changed = await prisma.matchResultVersion.findMany({
      where: { version: 2 },
    });
    expect(changed.map((r) => [r.homeGoals, r.awayGoals])).toEqual([[2, 1]]);
    // A correction is known from the import that brought it, never backdated to the match.
    const artifact = await prisma.sourceArtifact.findUniqueOrThrow({
      where: { id: changed[0].sourceArtifactId },
    });
    expect([
      changed[0].resultAvailabilityQuality,
      changed[0].resultAvailableAt,
    ]).toEqual(['OBSERVED', artifact.collectedAt]);
    expect(f1920.anomalies.map((a) => a.code)).toContain(
      'RESULT_DIFFERS_FROM_STORED',
    );
    const queued = await prisma.identityResolutionQueue.findMany({
      where: { status: 'PENDING' },
    });
    expect(queued.map((q) => q.externalId)).toEqual(['Synth Newcomer']);
  });

  it('never bulk-creates a name that has an alias candidate', async () => {
    await runImport('v1');
    await createAllTeams();
    // Alias pointing at an existing team, same normalized form as the future unknown name.
    const north = await prisma.team.findFirstOrThrow({
      where: { name: 'Synth North' },
    });
    await prisma.teamAlias.create({
      data: {
        teamId: north.id,
        alias: 'Synth Newcomer',
        normalizedAlias: normalizeName('Synth Newcomer'),
      },
    });
    await runImport('v2');
    const r = await createAllTeams();
    expect(r.created).toHaveLength(0);
    expect(r.leftForManualDecision).toEqual(['Synth Newcomer']);
  });

  it('reports coverage per season with the current season in progress', async () => {
    await runImport('v1');
    await createAllTeams();
    await runImport('v1');
    const coverage = await buildCoverageReport(new PrismaHistoryStore(prisma), {
      year: 2019,
      month: 9,
      day: 1,
    });
    expect(
      coverage.lines.map((l) => [l.season, l.matches, l.status, l.role]),
    ).toEqual([
      ['2018-2019', 2, 'PARTIAL', 'TRAINING_HISTORY'],
      ['2019-2020', 2, 'IN_PROGRESS', 'EVALUATION_TARGET'],
    ]);
    expect(coverage.uncoveredMarkets).toEqual(['BTTS']);
  });
});
