import { createHash } from 'node:crypto';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource, LeagueDataset } from '../ports/league-data-source';
import { MarketDataSource, MarketQuote } from '../ports/market-data-source';
import {
  ManifestRecord,
  PredictionModel,
  PredictionRecord,
  PredictionStore,
} from '../ports/prediction-store';
import { compareModels } from './compare-models';
import { ComparisonConfig } from './comparison-config';
import { runElo } from './elo-model';
import { runGoalModels } from './goal-models';
import { buildLeagueTimeline } from '../../domain/model/information-set';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number): Instant => instantFromEpochMs(ms);

/**
 * Synthetic league over three seasons with a promotion between seasons: 6 teams per season,
 * double round robin, exact kickoff times, deterministic pseudo-random scores.
 */
function syntheticLeague(): LeagueMatchRecord[] {
  const seasons = [
    { label: '2019-2020', teams: ['a', 'b', 'c', 'd', 'e', 'f'] },
    { label: '2020-2021', teams: ['a', 'b', 'c', 'd', 'e', 'g'] },
    { label: '2021-2022', teams: ['a', 'b', 'c', 'd', 'g', 'h'] },
  ];
  const records: LeagueMatchRecord[] = [];
  let k = 0;
  let seed = 7;
  const rnd = () =>
    (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  seasons.forEach((s, si) => {
    const t0 = Date.UTC(2019 + si, 7, 3, 15, 0);
    let round = 0;
    for (let leg = 0; leg < 2; leg += 1) {
      for (let r = 0; r < 5; r += 1, round += 1) {
        for (let i = 0; i < 3; i += 1) {
          const x = s.teams[(r + i) % 6];
          const y =
            s.teams[
              (r + 5 - i) % 6 === (r + i) % 6 ? (r + 3) % 6 : (r + 5 - i) % 6
            ];
          const [home, away] = leg === 0 ? [x, y] : [y, x];
          const kickoff = t0 + round * 7 * DAY + i * 2 * HOUR;
          k += 1;
          records.push({
            matchId: `m${String(k).padStart(4, '0')}`,
            seasonLabel: s.label,
            homeTeamId: home,
            awayTeamId: away,
            schedule: {
              versionId: `s${k}`,
              scheduledKickoffAt: at(kickoff),
              kickoffPrecision: 'EXACT_TIME',
              isNeutralVenue: false,
              status: 'SCHEDULED',
              isConfirmed: true,
              collectedAt: at(Date.UTC(2026, 11, 22)),
              availableAt: at(kickoff - 7 * DAY),
              availabilityQuality: 'ESTIMATED',
            },
            result: {
              homeGoals: Math.floor(rnd() * 4),
              awayGoals: Math.floor(rnd() * 3),
              collectedAt: at(Date.UTC(2026, 11, 22)),
              availableAt: at(kickoff + 150 * 60_000),
              availabilityQuality: 'ESTIMATED',
            },
            eligibleForGoalModel: true,
            eligibleForRating: true,
            eligibleForEvaluation: true,
          });
        }
      }
    }
  });
  return records;
}

class FakeSource implements LeagueDataSource {
  constructor(private readonly records: LeagueMatchRecord[]) {}
  async loadLeague(competitionCode: string): Promise<LeagueDataset> {
    return {
      competitionCode,
      records: this.records,
      versionEntries: this.records
        .map((r) => `${r.matchId}|${r.schedule.versionId}`)
        .sort(),
      artifactIds: ['artifact-1'],
      artifactSha256: ['a'.repeat(64)],
    };
  }
}

class FakeMarkets implements MarketDataSource {
  constructor(private readonly quotes: Map<string, MarketQuote[]>) {}
  async loadMarketQuotes(): Promise<
    ReadonlyMap<string, readonly MarketQuote[]>
  > {
    return this.quotes;
  }
}

class MemoryStore implements PredictionStore {
  readonly saved: {
    model: PredictionModel;
    predictions: readonly PredictionRecord[];
  }[] = [];
  readonly manifests: ManifestRecord[] = [];
  async saveManifest(m: ManifestRecord): Promise<string> {
    this.manifests.push(m);
    return `manifest-${this.manifests.length}`;
  }
  async savePredictions(
    _id: string,
    predictions: readonly PredictionRecord[],
    model: PredictionModel = 'POISSON',
  ) {
    this.saved.push({ model, predictions });
    return { inserted: predictions.length, existing: 0 };
  }
}

const hasher: Hasher = {
  sha256: (t) => createHash('sha256').update(t, 'utf8').digest('hex'),
};

const smallConfig: ComparisonConfig = {
  competitions: ['L1'],
  horizonsMinutes: [10],
  primaryHorizonMinutes: 10,
  validationSeasons: ['2020-2021'],
  testSeasons: ['2021-2022'],
  goalGrid: {
    halfLifeDays: [180, 365],
    regularization: [0.01],
    promotedTeamPrior: [false, true],
  },
  minimumEffectiveSampleSize: 0,
  effectiveSampleSizeReport: [0, 5],
  eloGrid: {
    initialRating: 1500,
    kFactors: [20],
    homeAdvantages: [60],
    seasonRegression: [0.2],
  },
  champion: {
    halfLifeDays: 365,
    nu: 0.01,
    promotedTeamPrior: false,
    xiPerDay: 0.0019,
  },
  dualTemporalGrid: { shortHalfLifeDays: [60], eta: [0, 0.3] },
};

describe('compareModels (in-memory, synthetic league)', () => {
  const records = syntheticLeague();
  const quotes = new Map<string, MarketQuote[]>();
  for (const r of records) {
    quotes.set(r.matchId, [
      {
        operator: 'BET365',
        market: 'MATCH_RESULT',
        phase: 'PRE_CLOSING',
        prices: { HOME_WIN: 2.1, DRAW: 3.4, AWAY_WIN: 3.6 },
      },
      // Incomplete series: must be rejected, never completed from another operator.
      {
        operator: 'PINNACLE',
        market: 'MATCH_RESULT',
        phase: 'PRE_CLOSING',
        prices: { HOME_WIN: 2.0, DRAW: 3.5 },
      },
    ]);
  }

  const run = async (store = new MemoryStore()) => ({
    store,
    out: await compareModels({
      source: new FakeSource(records),
      markets: new FakeMarkets(quotes),
      store,
      hasher,
      engineVersion: 'test-engine',
      config: smallConfig,
    }),
  });

  it('compares the four models at constant perimeter on test seasons only', async () => {
    const { out } = await run();
    const h = out.report.horizons[0];
    expect(h.perimeter).toBeGreaterThan(0);
    for (const m of [
      'CHAMPION_POISSON',
      'POISSON',
      'DIXON_COLES',
      'ELO',
      'DUAL_TEMPORAL',
    ]) {
      expect(h.overall[m].count).toBe(h.perimeter);
    }
    expect(h.overall.ELO.overUnder25).toBeNull();
    expect(h.overall.ELO.btts).toBeNull();
    // DC never changes Over/Under 2.5 relative to Poisson with the same configuration.
    const sel = out.report.selections[0];
    if (
      JSON.stringify(sel.poisson.config) ===
      JSON.stringify(sel.dixonColes.config)
    ) {
      expect(h.overall.DIXON_COLES.overUnder25!.logLoss).toBeCloseTo(
        h.overall.POISSON.overUnder25!.logLoss!,
        12,
      );
    }
  });

  it('selects every grid on a constant validation perimeter and reports Elo skips', async () => {
    const { out } = await run();
    for (const sel of out.report.selections) {
      expect(sel.validationPerimeter.goal).toBeGreaterThan(0);
      expect(sel.validationPerimeter.elo).toBeGreaterThan(0);
      for (const g of [...sel.poisson.grid, ...sel.dixonColes.grid])
        expect(g.count).toBe(sel.validationPerimeter.goal);
      for (const g of sel.elo.grid)
        expect(g.count).toBe(sel.validationPerimeter.elo);
      expect(sel.eloGridCalibrationSkips).toBeGreaterThanOrEqual(0);
    }
    // Tiny synthetic league: early calibrations may lack an outcome class (reported as such);
    // the solver itself must never fail.
    for (const h of out.report.horizons) {
      for (const reasons of Object.values(h.eloSkipped))
        for (const reason of Object.keys(reasons))
          expect([
            'ELO_CALIBRATION_NOT_CONVERGED',
            'ELO_CALIBRATION_NON_FINITE',
            'ELO_CALIBRATION_SINGULAR_HESSIAN',
          ]).not.toContain(reason);
      expect(Object.keys(h.eloSkipped).length).toBeGreaterThan(0);
    }
  });

  it('compares each market series on its own subset without substitution', async () => {
    const { out } = await run();
    const lines = out.report.horizons[0].market;
    const bet365 = lines.find(
      (l) => l.operator === 'BET365' && l.method === 'MULTIPLICATIVE',
    );
    const pinnacle = lines.find(
      (l) => l.operator === 'PINNACLE' && l.method === 'MULTIPLICATIVE',
    );
    expect(bet365!.count).toBe(out.report.horizons[0].perimeter);
    expect(pinnacle!.count).toBe(0);
    expect(pinnacle!.invalid).toBe(out.report.horizons[0].perimeter);
    expect(pinnacle!.marketLogLoss).toBeNull();
  });

  it('compares additive, Power and Shin to the multiplicative reference, per series', async () => {
    const { out } = await run();
    const lines = out.report.horizons[0].market.filter(
      (l) => l.operator === 'BET365',
    );
    expect(lines.map((l) => l.method)).toEqual([
      'MULTIPLICATIVE',
      'ADDITIVE',
      'POWER',
      'SHIN',
    ]);
    const [reference, ...alternatives] = lines;
    expect(reference.vsMultiplicative).toBeNull();
    for (const l of alternatives) {
      expect(l.count + l.invalid).toBe(reference.count + reference.invalid);
      expect(l.vsMultiplicative!.count).toBe(l.count);
      expect(l.marketLogLoss).not.toBe(reference.marketLogLoss);
    }
    expect(out.report.marginRemovalVersion).toBe('margin-removal-v2');
  });

  it('selects the dual time scale on validation; eta = 0 reproduces the champion exactly', async () => {
    const { out } = await run();
    const sel = out.report.selections[0].dualTemporal;
    expect(sel.grid.map((g) => g.config)).toEqual([
      { shortHalfLifeDays: 60, eta: 0 },
      { shortHalfLifeDays: 60, eta: 0.3 },
    ]);
    expect(sel.validationPerimeter).toBeGreaterThan(0);
    const best = Math.min(...sel.grid.map((g) => g.criterion!));
    expect(sel.grid.find((g) => g.config === sel.config)!.criterion).toBe(best);
    const paired =
      out.report.horizons[0].paired['DUAL_TEMPORAL-CHAMPION_POISSON/1X2'];
    expect(paired.count).toBe(out.report.horizons[0].perimeter);
    if (sel.config.eta === 0) expect(paired.meanDifference).toBe(0);
  });

  it('evaluates the consensus on test seasons; the incomplete Pinnacle series is never used', async () => {
    const { out } = await run();
    const c = out.report.horizons[0].consensus;
    expect(c.marketSeries.operator).toBe('BET365');
    const mr = c.markets.find((m) => m.market === 'MATCH_RESULT')!;
    expect(mr.testCount.independent).toBeGreaterThan(0);
    // Synthetic Bet365 1X2 quotes exist, O/U quotes do not: no consensus record is archived.
    expect(mr.testCount.withMarket).toBe(mr.testCount.independent);
    const ou = c.markets.find((m) => m.market === 'OVER_UNDER_2_5')!;
    expect(ou.testCount.withMarket).toBe(0);
  });

  it('persists one manifest per model; Elo predictions carry only 1X2', async () => {
    const { store, out } = await run();
    expect(store.manifests.map((m) => m.modelVersion)).toEqual([
      'poisson-independent-v1',
      'dixon-coles-two-stage-v1',
      'elo-1x2-v1',
      'consensus-v1-independent',
      'consensus-v1-with-market',
    ]);
    // Consensus series under their own families; the dual time-scale challenger is not persisted.
    expect(store.saved.map((s) => s.model)).toEqual([
      'POISSON',
      'DIXON_COLES',
      'ELO',
      'CONSENSUS_INDEPENDENT',
      'CONSENSUS_WITH_MARKET',
    ]);
    const elo = store.saved.find((s) => s.model === 'ELO')!;
    expect(elo.predictions.length).toBeGreaterThan(0);
    expect('over25' in elo.predictions[0].probabilities).toBe(false);
    const independent = store.saved.find(
      (s) => s.model === 'CONSENSUS_INDEPENDENT',
    )!;
    expect(independent.predictions.length).toBeGreaterThan(0);
    // All three markets archived (BTTS is the independent calibrated BTTS).
    expect('bttsYes' in independent.predictions[0].probabilities).toBe(true);
    expect(Object.keys(out.report.manifests).sort()).toEqual([
      'CONSENSUS_INDEPENDENT',
      'CONSENSUS_WITH_MARKET',
      'DIXON_COLES',
      'ELO',
      'POISSON',
    ]);
    expect(out.report.dualTemporalVersion).toBe('poisson-dual-temporal-v1');
  });

  it('persists only the requested families; manifests are reported for all', async () => {
    const store = new MemoryStore();
    const out = await compareModels({
      source: new FakeSource(records),
      markets: new FakeMarkets(quotes),
      store,
      hasher,
      engineVersion: 'test-engine',
      config: smallConfig,
      persistModels: ['CONSENSUS_INDEPENDENT', 'CONSENSUS_WITH_MARKET'],
    });
    expect(store.saved.map((s) => s.model)).toEqual([
      'CONSENSUS_INDEPENDENT',
      'CONSENSUS_WITH_MARKET',
    ]);
    expect(store.manifests.map((m) => m.modelVersion)).toEqual([
      'consensus-v1-independent',
      'consensus-v1-with-market',
    ]);
    expect(Object.keys(out.report.manifests)).toHaveLength(5);
    expect(Object.keys(out.report.persisted).sort()).toEqual([
      'CONSENSUS_INDEPENDENT',
      'CONSENSUS_WITH_MARKET',
    ]);
  });

  it('is deterministic: identical inputs give identical reports and manifests', async () => {
    const a = await run();
    const b = await run();
    expect(JSON.stringify(a.out.report)).toBe(JSON.stringify(b.out.report));
  });

  it('reports the STRICT perimeter as empty (no OBSERVED results)', async () => {
    const { out } = await run();
    expect(out.report.strictPerimeter.admissible).toBe(0);
  });
});

describe('goal and Elo runners: no leakage at 15:00 / 15:55', () => {
  it('a result available after T never enters a fit or an Elo rating', () => {
    const records = syntheticLeague().filter(
      (r) => r.seasonLabel !== '2021-2022',
    );
    // Two matches on the same afternoon: 15:00 and 16:00 (decision 15:50 at H-10min).
    const last = records[records.length - 1];
    const k0 = last.schedule.scheduledKickoffAt + 7 * DAY;
    const mk = (
      id: string,
      kickoff: number,
      home: string,
      away: string,
      hg: number,
    ) => ({
      ...last,
      matchId: id,
      homeTeamId: home,
      awayTeamId: away,
      schedule: {
        ...last.schedule,
        versionId: `v-${id}`,
        scheduledKickoffAt: at(kickoff),
        availableAt: at(kickoff - 7 * DAY),
      },
      result: {
        ...last.result!,
        homeGoals: hg,
        awayGoals: 0,
        availableAt: at(kickoff + 150 * 60_000),
      },
    });
    const early = (hg: number) => mk('z-early', k0, 'a', 'b', hg);
    const late = mk('z-late', k0 + HOUR, 'c', 'd', 1);
    const predictLate = (hg: number) => {
      const all = [...records, early(hg), late];
      const timeline = buildLeagueTimeline(all, 'ESTIMATED_SIMULATION');
      const seasons = new Set([late.seasonLabel]);
      const goal = runGoalModels({
        timeline,
        records: all,
        config: { halfLifeDays: 180, nu: 0.01, promotedTeamPrior: false },
        horizonsMinutes: [10],
        seasons,
      })
        .rows.get(10)!
        .find((r) => r.matchId === 'z-late')!;
      const elo = runElo({
        timeline,
        records: all,
        config: {
          initialRating: 1500,
          k: 20,
          homeAdvantage: 60,
          seasonRegression: 0.2,
        },
        horizonsMinutes: [10],
        seasons,
      })
        .rows.get(10)!
        .find((r) => r.matchId === 'z-late')!;
      return { goal: goal.poisson, elo: elo.probabilities };
    };
    // Changing the 15:00 score (known only at 17:30) must not change the 16:00 prediction.
    expect(predictLate(0)).toEqual(predictLate(7));
  });
});
