import { createHash } from 'node:crypto';
import { PrismaClient } from '.prisma/engine-client';
import {
  DEFAULT_POISSON_BACKTEST_CONFIG,
  runPoissonBacktest,
} from '../../src/application/backtest/run-poisson-backtest';
import { FOOTBALL_DATA_CO_UK } from '../../src/application/history/history-reference';
import { importHistory } from '../../src/application/history/import-history';
import { createIdentityResolution } from '../../src/application/history/resolve-identities';
import { Instant, instantFromEpochMs } from '../../src/domain/shared/instant';
import { LocalFootballDataCoUkSource } from '../../src/infrastructure/football-data-co-uk/local-history-source';
import {
  PrismaBacktestDataSource,
  PrismaPredictionStore,
} from '../../src/infrastructure/persistence/prisma-backtest-store';
import { PrismaHistoryStore } from '../../src/infrastructure/persistence/prisma-history-store';
import { PrismaIdentityResolutionStore } from '../../src/infrastructure/persistence/prisma-identity-resolution-store';
import { createTestClient, truncateAll } from './engine-test-db';

const FIXTURES = `${__dirname}/../fixtures/football-data-co-uk/v1`;
const clock = {
  now: (): Instant => instantFromEpochMs(Date.UTC(2026, 11, 22, 12)),
};
const hasher = {
  sha256: (t: string) => createHash('sha256').update(t, 'utf8').digest('hex'),
};
const config = { ...DEFAULT_POISSON_BACKTEST_CONFIG, competitions: ['L1'] };

describe('Poisson backtest persistence (integration, synthetic fixtures)', () => {
  let prisma: PrismaClient;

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
      note: 'synthetic fixture teams',
    });
    await importHistory(deps);
  });

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  const run = () =>
    runPoissonBacktest({
      source: new PrismaBacktestDataSource(prisma),
      store: new PrismaPredictionStore(prisma),
      hasher,
      engineVersion: 'test-engine',
      config,
    });

  it('stores one manifest and immutable predictions, idempotently', async () => {
    const first = await run();
    const second = await run();
    expect(second.manifestSha256).toBe(first.manifestSha256);
    expect(second.persisted).toEqual({
      inserted: 0,
      existing: first.persisted.inserted,
    });
    expect(await prisma.experimentManifest.count()).toBe(1);
    const manifest = await prisma.experimentManifest.findFirstOrThrow();
    expect(manifest.runKind).toBe('BACKTEST');
    expect(manifest.modelVersion).toBe(first.modelVersion);
    expect(await prisma.experimentManifestArtifact.count()).toBeGreaterThan(0);

    const predictions = await prisma.prediction.findMany({
      include: { matchResult: true, overUnder25: true, btts: true },
    });
    expect(predictions).toHaveLength(first.persisted.inserted);
    for (const p of predictions) {
      expect(p.model).toBe('POISSON');
      expect(p.decisionAt.getTime()).toBeLessThan(p.lockAt.getTime());
      expect(p.scopeKey).toMatch(
        /^competition=L1;horizon=H-(10min|1h|24h);perimeter=ESTIMATED_SIMULATION$/,
      );
      const mr = p.matchResult!;
      expect(mr.homeWin + mr.draw + mr.awayWin).toBeCloseTo(1, 12);
      expect(p.overUnder25!.over + p.overUnder25!.under).toBeCloseTo(1, 12);
      expect(p.btts!.yes + p.btts!.no).toBeCloseTo(1, 12);
    }
    const one = predictions[0];
    await expect(
      prisma.prediction.update({
        where: { id: one.id },
        data: { scopeKey: 'tampered' },
      }),
    ).rejects.toThrow();
  });

  it('stores the Stage 2 consensus families under their own model and manifest', async () => {
    const store = new PrismaPredictionStore(prisma);
    const source = await prisma.prediction.findFirstOrThrow({
      where: { model: 'POISSON' },
    });
    const record = {
      matchId: source.matchId,
      scheduleVersionId: source.scheduleVersionId,
      scopeKey: source.scopeKey,
      decisionAt: instantFromEpochMs(source.decisionAt.getTime()),
      lockAt: instantFromEpochMs(source.lockAt.getTime()),
      probabilities: {
        homeWin: 0.5,
        draw: 0.3,
        awayWin: 0.2,
        over25: 0.55,
        under25: 0.45,
        bttsYes: 0.6,
        bttsNo: 0.4,
      },
    };
    for (const model of [
      'CONSENSUS_INDEPENDENT',
      'CONSENSUS_WITH_MARKET',
    ] as const) {
      const manifestId = await store.saveManifest({
        manifestSha256: hasher.sha256(model),
        runKind: 'BACKTEST',
        engineVersion: 'test-engine',
        modelVersion: `consensus-v1-${model}`,
        configSha256: hasher.sha256(`${model}-config`),
        config: { model },
        datasetSha256: hasher.sha256('dataset'),
        numberConvention: 'IEEE754_FLOAT64',
        artifactIds: [],
      });
      expect(await store.savePredictions(manifestId, [record], model)).toEqual({
        inserted: 1,
        existing: 0,
      });
      expect(await store.savePredictions(manifestId, [record], model)).toEqual({
        inserted: 0,
        existing: 1,
      });
      const stored = await prisma.prediction.findMany({
        where: { manifestId },
        include: { btts: true },
      });
      expect(stored.map((p) => p.model)).toEqual([model]);
      expect(stored[0].btts!.yes).toBe(0.6);
    }
  });

  it('keeps the strict perimeter empty on estimated-only history', async () => {
    const report = await run();
    const strict = report.leagues.filter((l) => l.perimeter === 'STRICT');
    expect(
      strict.flatMap((l) => l.horizons).every((h) => h.predictions === 0),
    ).toBe(true);
    expect(report.clv).toBeNull();
  });
});
