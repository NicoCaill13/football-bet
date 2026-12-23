import { DIXON_COLES_VERSION } from '../../domain/model/dixon-coles';
import { DUAL_TEMPORAL_VERSION } from '../../domain/model/dual-temporal';
import { EloConfig, ELO_VERSION } from '../../domain/model/elo';
import {
  DEFAULT_ORDERED_LOGIT_SETTINGS,
  ORDERED_LOGIT_VERSION,
} from '../../domain/model/ordered-logit';
import {
  comparePaired,
  PairedComparison,
  weekBlock,
} from '../../domain/evaluation/paired-comparison';
import { buildScopeKey } from '../../domain/identity/identity-resolution';
import {
  MARGIN_METHODS,
  MARGIN_REMOVAL_VERSION,
  MarginMethod,
  removeMargin,
} from '../../domain/market/margin-removal';
import {
  buildLeagueTimeline,
  decisionFor,
} from '../../domain/model/information-set';
import {
  isBttsYes,
  isOver25,
  MetricSummary,
  Score,
  scoreBinary,
  scoreMatchResult,
  summarize,
} from '../../domain/model/metrics';
import {
  DEFAULT_SOLVER_SETTINGS,
  POISSON_SOLVER_VERSION,
} from '../../domain/model/poisson-fit';
import { RESIDUAL_MASS_LIMIT } from '../../domain/model/score-matrix';
import { canonicalJson } from '../../domain/shared/canonical-json';
import { POISSON_MODEL_VERSION } from '../backtest/run-poisson-backtest';
import {
  buildManifest,
  datasetFingerprint,
} from '../manifests/manifest-builder';
import {
  BacktestDataSource,
  Hasher,
  LeagueDataset,
  MarketDataSource,
  MarketQuote,
  PredictionModel,
  PredictionRecord,
  PredictionStore,
} from '../ports/backtest-store';
import { EloRow, EloSkips, runElo } from './elo-model';
import {
  DualTemporalRow,
  DualTemporalVariant,
  runDualTemporal,
  variantKey,
} from './dual-temporal-model';
import {
  CONSENSUS_MARKET_SERIES,
  CONSENSUS_VERSION,
  ConsensusReport,
  ConsensusRow,
  evaluateConsensus,
} from './consensus-evaluation';
import { GoalModelConfig, GoalRow, runGoalModels } from './goal-models';

// v2: constant validation perimeter for grid selection, Elo skips reported.
// v3: margin removal methods. v4: dual time-scale challenger (DUAL_TEMPORAL).
// v5: consensus and output calibration (independent / with market).
export const COMPARISON_VERSION = 'champion-challenger-v5';
const MODE = 'ESTIMATED_SIMULATION' as const;

export interface ComparisonConfig {
  readonly competitions: readonly string[];
  readonly horizonsMinutes: readonly number[];
  readonly primaryHorizonMinutes: number;
  readonly validationSeasons: readonly string[];
  readonly testSeasons: readonly string[];
  readonly goalGrid: {
    readonly halfLifeDays: readonly number[];
    readonly regularization: readonly number[];
    readonly promotedTeamPrior: readonly boolean[];
  };
  /** Fixed (changes the predicted set, so not selected on Log-Loss); trade-off reported. */
  readonly minimumEffectiveSampleSize: number;
  readonly effectiveSampleSizeReport: readonly number[];
  readonly eloGrid: {
    readonly initialRating: number;
    readonly kFactors: readonly number[];
    readonly homeAdvantages: readonly number[];
    readonly seasonRegression: readonly number[];
  };
  /** Lot 2 champion (xi = 0.0019/day, nu = 0.01, neutral prior). */
  readonly champion: GoalModelConfig;
  /**
   * Dual time scale (spec 4): long scale = champion, blended with a short scale. eta = 0 is the
   * champion itself, so the grid always contains the reference.
   */
  readonly dualTemporalGrid: {
    readonly shortHalfLifeDays: readonly number[];
    readonly eta: readonly number[];
  };
}

export const DEFAULT_COMPARISON_CONFIG: ComparisonConfig = Object.freeze({
  competitions: ['L1', 'LL', 'PL', 'SA', 'BUN'],
  horizonsMinutes: [10, 60, 1440],
  primaryHorizonMinutes: 10,
  validationSeasons: ['2019-2020', '2020-2021', '2021-2022'],
  testSeasons: [
    '2022-2023',
    '2023-2024',
    '2024-2025',
    '2025-2026',
    '2026-2027',
  ],
  goalGrid: {
    halfLifeDays: [45, 90, 180, 365, 730],
    regularization: [0.0001, 0.001, 0.01, 0.1],
    promotedTeamPrior: [false, true],
  },
  minimumEffectiveSampleSize: 8,
  effectiveSampleSizeReport: [5, 8, 12],
  eloGrid: {
    initialRating: 1500,
    kFactors: [10, 20, 30, 40],
    homeAdvantages: [40, 60, 80],
    seasonRegression: [0.1, 0.2, 0.3],
  },
  champion: {
    halfLifeDays: 365,
    nu: 0.01,
    promotedTeamPrior: false,
    xiPerDay: 0.0019,
  },
  dualTemporalGrid: {
    shortHalfLifeDays: [45, 60, 90],
    eta: [0, 0.1, 0.2, 0.3, 0.5],
  },
});

// ---------------------------------------------------------------------------------------------
// Scoring helpers
// ---------------------------------------------------------------------------------------------

interface MarketTriplet {
  readonly homeWin: number;
  readonly draw: number;
  readonly awayWin: number;
  readonly over25?: number;
  readonly under25?: number;
  readonly bttsYes?: number;
  readonly bttsNo?: number;
}

interface Scored {
  readonly matchResult: Score;
  readonly overUnder25: Score | null;
  readonly btts: Score | null;
}

function scoreRow(p: MarketTriplet, hg: number, ag: number): Scored {
  return {
    matchResult: scoreMatchResult(p, hg, ag),
    overUnder25:
      p.over25 === undefined || p.under25 === undefined
        ? null
        : scoreBinary(p.over25, p.under25, isOver25(hg, ag)),
    btts:
      p.bttsYes === undefined || p.bttsNo === undefined
        ? null
        : scoreBinary(p.bttsYes, p.bttsNo, isBttsYes(hg, ag)),
  };
}

const meanGoalLogLoss = (s: Scored): number =>
  (s.matchResult.logLoss + s.overUnder25!.logLoss + s.btts!.logLoss) / 3;

export interface ModelSummary {
  readonly count: number;
  readonly matchResult: MetricSummary;
  readonly overUnder25: MetricSummary | null;
  readonly btts: MetricSummary | null;
}

function summarizeScored(
  scored: readonly Scored[],
  goalMarkets: boolean,
): ModelSummary {
  return {
    count: scored.length,
    matchResult: summarize(scored.map((s) => s.matchResult)),
    overUnder25: goalMarkets
      ? summarize(scored.map((s) => s.overUnder25!))
      : null,
    btts: goalMarkets ? summarize(scored.map((s) => s.btts!)) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Report shapes
// ---------------------------------------------------------------------------------------------

export interface GridLine {
  readonly config: GoalModelConfig | EloConfig | DualTemporalVariant;
  /** Selection criterion on the validation seasons (lower is better). */
  readonly criterion: number | null;
  readonly count: number;
}

export interface Selection {
  readonly horizonMinutes: number;
  readonly poisson: {
    readonly config: GoalModelConfig;
    readonly grid: readonly GridLine[];
  };
  readonly dixonColes: {
    readonly config: GoalModelConfig;
    readonly grid: readonly GridLine[];
  };
  readonly elo: {
    readonly config: EloConfig;
    readonly grid: readonly GridLine[];
  };
  /** Selected on its own constant validation perimeter (rows where every scale fits). */
  readonly dualTemporal: {
    readonly config: DualTemporalVariant;
    readonly grid: readonly GridLine[];
    readonly validationPerimeter: number;
  };
  /** Size of the constant validation perimeter used by the goal grids and the Elo grid. */
  readonly validationPerimeter: { readonly goal: number; readonly elo: number };
  /** Elo calibration failures summed over the whole validation grid (all configs, horizons). */
  readonly eloGridCalibrationSkips: number;
  readonly promotedPriorAblation: {
    readonly bestWithout: number | null;
    readonly bestWith: number | null;
  };
}

export interface MarketReferenceLine {
  readonly operator: string;
  readonly market: 'MATCH_RESULT' | 'OVER_UNDER_2_5';
  readonly phase: string;
  /** Margin removal method; MULTIPLICATIVE is the reference. */
  readonly method: MarginMethod;
  readonly count: number;
  /** Quotes of this series rejected for this method (input or distribution). */
  readonly invalid: number;
  readonly marketLogLoss: number | null;
  /** Paired loss difference (method - MULTIPLICATIVE) on matches valid for both; null for the reference. */
  readonly vsMultiplicative: PairedComparison | null;
  readonly vs: Readonly<
    Record<
      string,
      {
        readonly modelLogLoss: number | null;
        readonly paired: PairedComparison;
      }
    >
  >;
}

export interface HorizonComparison {
  readonly horizonMinutes: number;
  readonly principal: boolean;
  /** Constant perimeter: test matches predicted by Champion, Poisson, Dixon-Coles and Elo. */
  readonly perimeter: number;
  /** Elo decisions skipped for the selected config (validation + test seasons), by reason. */
  /** Dual time-scale rows skipped per competition (fit failures of any scale). */
  readonly dualTemporalSkipped: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  readonly eloSkipped: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  readonly byCompetition: Readonly<
    Record<string, Readonly<Record<string, ModelSummary>>>
  >;
  readonly overall: Readonly<Record<string, ModelSummary>>;
  readonly paired: Readonly<Record<string, PairedComparison>>;
  readonly market: readonly MarketReferenceLine[];
  /** Consensus and output calibration (weights and calibration on validation, metrics on test). */
  readonly consensus: ConsensusReport;
  readonly effectiveSampleSize: readonly {
    readonly threshold: number;
    readonly coverage: number;
    readonly poisson: ModelSummary;
  }[];
  readonly promotedPriorAblationTest: {
    readonly selectedPrior: boolean;
    readonly count: number;
    readonly selected: number | null;
    readonly flipped: number | null;
  };
  readonly rho: {
    readonly fits: number;
    readonly status: Readonly<Record<string, number>>;
    readonly failures: Readonly<Record<string, number>>;
    readonly clampedShare: number | null;
    readonly atBoundShare: number | null;
    readonly estimatedRhoQuantiles: readonly (number | null)[];
  };
}

export interface ComparisonReport {
  readonly version: string;
  readonly marginRemovalVersion: string;
  readonly engineVersion: string;
  readonly datasetSha256: string;
  readonly configSha256: string;
  readonly strictPerimeter: {
    readonly admissible: number;
    readonly note: string;
  };
  readonly selections: readonly Selection[];
  readonly horizons: readonly HorizonComparison[];
  readonly manifests: Readonly<Record<string, string>>;
  readonly persisted: Readonly<
    Record<string, { inserted: number; existing: number }>
  >;
  readonly notes: readonly string[];
}

export interface RhoTraceLine {
  readonly matchId: string;
  readonly competition: string;
  readonly horizonMinutes: number;
  readonly estimatedRho: number;
  readonly effectiveRho: number;
  readonly rhoWasClamped: boolean;
  readonly status: string;
}

// ---------------------------------------------------------------------------------------------
// Use case
// ---------------------------------------------------------------------------------------------

interface LeagueContext {
  readonly dataset: LeagueDataset;
  readonly timeline: ReturnType<typeof buildLeagueTimeline>;
  readonly quotes: ReadonlyMap<string, readonly MarketQuote[]>;
}

/** Persisted series: the three Lot 3 families plus the dual time-scale challenger. */
type PersistedModel =
  | PredictionModel
  | 'DUAL_TEMPORAL'
  | 'CONSENSUS_INDEPENDENT'
  | 'CONSENSUS_WITH_MARKET';

const keyOf = (c: GoalModelConfig): string =>
  `${c.halfLifeDays}|${c.nu}|${c.promotedTeamPrior}|${c.xiPerDay ?? ''}`;
const eloKey = (c: EloConfig): string =>
  `${c.k}|${c.homeAdvantage}|${c.seasonRegression}`;

type GoalRuns = Map<string, Map<number, GoalRow[]>>; // competition -> horizon -> rows
type EloRuns = Map<string, Map<number, EloRow[]>>;

/**
 * Champion / Challenger comparison at constant perimeter. Hyperparameters are common to the five
 * leagues (strengths are still fitted per league) and selected per horizon on the validation
 * seasons only; every reported metric is on the test seasons. Market references are descriptive
 * (provider-grouped, never timestamped) and compared on their own match subsets, one series at a
 * time: no substitution between operators or phases. CLV stays null.
 */
export async function compareModels(deps: {
  readonly source: BacktestDataSource;
  readonly markets: MarketDataSource;
  readonly store: PredictionStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config?: ComparisonConfig;
  readonly persist?: boolean;
  readonly onProgress?: (message: string) => void;
}): Promise<{ report: ComparisonReport; rhoTraces: RhoTraceLine[] }> {
  const config = deps.config ?? DEFAULT_COMPARISON_CONFIG;
  const progress = deps.onProgress ?? (() => undefined);
  const leagues = new Map<string, LeagueContext>();
  let strictAdmissible = 0;
  for (const code of config.competitions) {
    const dataset = await deps.source.loadLeague(code);
    const quotes = await deps.markets.loadMarketQuotes(code);
    leagues.set(code, {
      dataset,
      timeline: buildLeagueTimeline(dataset.records, MODE),
      quotes,
    });
    for (const r of dataset.records) {
      if (decisionFor(r, config.primaryHorizonMinutes, 'PROSPECTIVE').ok)
        strictAdmissible += 1;
    }
  }
  const validation = new Set(config.validationSeasons);
  const evaluation = new Set([
    ...config.validationSeasons,
    ...config.testSeasons,
  ]);
  const test = new Set(config.testSeasons);

  // --- Validation grids ------------------------------------------------------------------------
  const goalConfigs: GoalModelConfig[] = [];
  for (const halfLifeDays of config.goalGrid.halfLifeDays)
    for (const nu of config.goalGrid.regularization)
      for (const promotedTeamPrior of config.goalGrid.promotedTeamPrior)
        goalConfigs.push({ halfLifeDays, nu, promotedTeamPrior });
  const eloConfigs: EloConfig[] = [];
  for (const k of config.eloGrid.kFactors)
    for (const homeAdvantage of config.eloGrid.homeAdvantages)
      for (const seasonRegression of config.eloGrid.seasonRegression)
        eloConfigs.push({
          initialRating: config.eloGrid.initialRating,
          k,
          homeAdvantage,
          seasonRegression,
        });

  const runGoal = (c: GoalModelConfig, seasons: ReadonlySet<string>) => {
    const runs: GoalRuns = new Map();
    const diag: Record<
      string,
      ReturnType<typeof runGoalModels>['diagnostics']
    > = {};
    for (const [code, ctx] of leagues) {
      const r = runGoalModels({
        timeline: ctx.timeline,
        records: ctx.dataset.records,
        config: c,
        horizonsMinutes: config.horizonsMinutes,
        seasons,
      });
      runs.set(code, r.rows);
      diag[code] = r.diagnostics;
    }
    return { runs, diag };
  };
  const runEloAll = (
    c: EloConfig,
    seasons: ReadonlySet<string>,
  ): { runs: EloRuns; skipped: Map<string, EloSkips> } => {
    const runs: EloRuns = new Map();
    const skipped = new Map<string, EloSkips>();
    for (const [code, ctx] of leagues) {
      const r = runElo({
        timeline: ctx.timeline,
        records: ctx.dataset.records,
        config: c,
        horizonsMinutes: config.horizonsMinutes,
        seasons,
      });
      runs.set(code, r.rows);
      skipped.set(code, r.skipped);
    }
    return { runs, skipped };
  };

  // Validation losses per configuration and horizon, keyed by competition|match. Criteria are
  // computed afterwards on the intersection of matches scored by EVERY configuration of the grid
  // (constant validation perimeter), never on configuration-dependent subsets.
  const matchKey = (code: string, matchId: string) => `${code}|${matchId}`;
  const goalLosses = new Map<
    string,
    Map<number, { p: Map<string, number>; dc: Map<string, number> }>
  >();
  goalConfigs.forEach((c, i) => {
    progress(`validation goal grid ${i + 1}/${goalConfigs.length}`);
    const { runs } = runGoal(c, validation);
    const byHorizon = new Map<
      number,
      { p: Map<string, number>; dc: Map<string, number> }
    >();
    for (const h of config.horizonsMinutes) {
      const p = new Map<string, number>();
      const dc = new Map<string, number>();
      for (const [code, rowsByH] of runs) {
        for (const row of rowsByH.get(h) ?? []) {
          // A match enters the goal perimeter only when both Poisson and Dixon-Coles exist.
          if (row.minEffectiveMatches < config.minimumEffectiveSampleSize)
            continue;
          if (!row.dixonColes) continue;
          const k = matchKey(code, row.matchId);
          p.set(
            k,
            meanGoalLogLoss(
              scoreRow(row.poisson, row.homeGoals, row.awayGoals),
            ),
          );
          dc.set(
            k,
            meanGoalLogLoss(
              scoreRow(row.dixonColes, row.homeGoals, row.awayGoals),
            ),
          );
        }
      }
      byHorizon.set(h, { p, dc });
    }
    goalLosses.set(keyOf(c), byHorizon);
  });

  const eloLosses = new Map<string, Map<number, Map<string, number>>>();
  let eloGridCalibrationSkips = 0;
  eloConfigs.forEach((c, i) => {
    progress(`validation Elo grid ${i + 1}/${eloConfigs.length}`);
    const { runs, skipped } = runEloAll(c, validation);
    for (const byH of skipped.values())
      for (const reasons of byH.values())
        for (const [reason, n] of Object.entries(reasons))
          if (reason.startsWith('ELO_CALIBRATION_'))
            eloGridCalibrationSkips += n;
    const byHorizon = new Map<number, Map<string, number>>();
    for (const h of config.horizonsMinutes) {
      const losses = new Map<string, number>();
      for (const [code, rowsByH] of runs)
        for (const row of rowsByH.get(h) ?? [])
          losses.set(
            matchKey(code, row.matchId),
            scoreMatchResult(row.probabilities, row.homeGoals, row.awayGoals)
              .logLoss,
          );
      byHorizon.set(h, losses);
    }
    eloLosses.set(eloKey(c), byHorizon);
  });

  const dualVariants: DualTemporalVariant[] = [];
  for (const shortHalfLifeDays of config.dualTemporalGrid.shortHalfLifeDays)
    for (const eta of config.dualTemporalGrid.eta)
      dualVariants.push({ shortHalfLifeDays, eta });
  const runDualAll = (
    variants: readonly DualTemporalVariant[],
    seasons: ReadonlySet<string>,
  ) => {
    const runs = new Map<string, Map<number, DualTemporalRow[]>>();
    const skipped: Record<string, Record<string, number>> = {};
    for (const [code, ctx] of leagues) {
      const r = runDualTemporal({
        timeline: ctx.timeline,
        records: ctx.dataset.records,
        long: config.champion,
        variants,
        horizonsMinutes: config.horizonsMinutes,
        seasons,
      });
      runs.set(code, r.rows);
      skipped[code] = r.diagnostics.skipped;
    }
    return { runs, skipped };
  };
  progress(`validation dual time-scale grid (${dualVariants.length} variants)`);
  const dualValidation = runDualAll(dualVariants, validation);
  const dualLosses = (h: number) => {
    const byVariant = new Map<string, Map<string, number>>(
      dualVariants.map((v) => [variantKey(v), new Map()]),
    );
    for (const [code, rowsByH] of dualValidation.runs)
      for (const row of rowsByH.get(h) ?? []) {
        if (row.minEffectiveMatches < config.minimumEffectiveSampleSize)
          continue;
        for (const v of dualVariants) {
          const p = row.variants.get(variantKey(v))!;
          byVariant
            .get(variantKey(v))!
            .set(
              matchKey(code, row.matchId),
              meanGoalLogLoss(scoreRow(p, row.homeGoals, row.awayGoals)),
            );
        }
      }
    return byVariant;
  };

  const selections: Selection[] = config.horizonsMinutes.map((h) => {
    const goalPerimeter = intersectKeys(
      goalConfigs.map((c) => goalLosses.get(keyOf(c))!.get(h)!.p),
    );
    const eloPerimeter = intersectKeys(
      eloConfigs.map((c) => eloLosses.get(eloKey(c))!.get(h)!),
    );
    const meanOn = (losses: Map<string, number>, keys: readonly string[]) =>
      mean(keys.map((k) => losses.get(k)!));
    const pGrid = goalConfigs.map((c) => ({
      config: c,
      criterion: meanOn(goalLosses.get(keyOf(c))!.get(h)!.p, goalPerimeter),
      count: goalPerimeter.length,
    }));
    const dcGrid = goalConfigs.map((c) => ({
      config: c,
      criterion: meanOn(goalLosses.get(keyOf(c))!.get(h)!.dc, goalPerimeter),
      count: goalPerimeter.length,
    }));
    const eGrid = eloConfigs.map((c) => ({
      config: c,
      criterion: meanOn(eloLosses.get(eloKey(c))!.get(h)!, eloPerimeter),
      count: eloPerimeter.length,
    }));
    const dualByVariant = dualLosses(h);
    const dualPerimeter = intersectKeys([...dualByVariant.values()]);
    const dGrid = dualVariants.map((v) => ({
      config: v,
      criterion: meanOn(dualByVariant.get(variantKey(v))!, dualPerimeter),
      count: dualPerimeter.length,
    }));
    const best = <T extends GridLine>(g: readonly T[]): T =>
      [...g].sort(
        (a, b) => (a.criterion ?? Infinity) - (b.criterion ?? Infinity),
      )[0];
    const bestFor = (prior: boolean) =>
      best(
        pGrid.filter(
          (g) => (g.config as GoalModelConfig).promotedTeamPrior === prior,
        ),
      ).criterion;
    return {
      horizonMinutes: h,
      poisson: { config: best(pGrid).config as GoalModelConfig, grid: pGrid },
      dixonColes: {
        config: best(dcGrid).config as GoalModelConfig,
        grid: dcGrid,
      },
      elo: { config: best(eGrid).config as EloConfig, grid: eGrid },
      dualTemporal: {
        config: best(dGrid).config as DualTemporalVariant,
        grid: dGrid,
        validationPerimeter: dualPerimeter.length,
      },
      promotedPriorAblation: {
        bestWithout: bestFor(false),
        bestWith: bestFor(true),
      },
      validationPerimeter: {
        goal: goalPerimeter.length,
        elo: eloPerimeter.length,
      },
      eloGridCalibrationSkips,
    };
  });

  // --- Evaluation runs of the selected configurations (validation + test seasons) -------------
  const goalRunCache = new Map<string, ReturnType<typeof runGoal>>();
  const goalRun = (c: GoalModelConfig) => {
    const k = keyOf(c);
    if (!goalRunCache.has(k)) {
      progress(`evaluation goal run ${k}`);
      goalRunCache.set(k, runGoal(c, evaluation));
    }
    return goalRunCache.get(k)!;
  };
  const eloRunCache = new Map<string, ReturnType<typeof runEloAll>>();
  const eloRun = (c: EloConfig) => {
    const k = eloKey(c);
    if (!eloRunCache.has(k)) {
      progress(`evaluation Elo run ${k}`);
      eloRunCache.set(k, runEloAll(c, evaluation));
    }
    return eloRunCache.get(k)!;
  };

  const dualRunCache = new Map<string, ReturnType<typeof runDualAll>>();
  const dualRun = (v: DualTemporalVariant) => {
    const k = variantKey(v);
    if (!dualRunCache.has(k)) {
      progress(`evaluation dual time-scale run ${k}`);
      dualRunCache.set(k, runDualAll([v], evaluation));
    }
    return dualRunCache.get(k)!;
  };

  const horizons: HorizonComparison[] = [];
  const rhoTraces: RhoTraceLine[] = [];
  const persistRows: Record<PersistedModel, PredictionRecord[]> = {
    POISSON: [],
    DIXON_COLES: [],
    ELO: [],
    DUAL_TEMPORAL: [],
    CONSENSUS_INDEPENDENT: [],
    CONSENSUS_WITH_MARKET: [],
  };

  for (const sel of selections) {
    const h = sel.horizonMinutes;
    const champion = goalRun(config.champion);
    const poisson = goalRun(sel.poisson.config);
    const dixon = goalRun(sel.dixonColes.config);
    const flipped = goalRun({
      ...sel.poisson.config,
      promotedTeamPrior: !sel.poisson.config.promotedTeamPrior,
    });
    const elo = eloRun(sel.elo.config);
    const dualKey = variantKey(sel.dualTemporal.config);
    const dual = dualRun(sel.dualTemporal.config);

    const index = <R extends { matchId: string }>(
      runs: Map<string, Map<number, R[]>>,
    ) => {
      const m = new Map<string, { code: string; row: R }>();
      for (const [code, byH] of runs)
        for (const row of byH.get(h) ?? []) m.set(row.matchId, { code, row });
      return m;
    };
    const champIdx = index(champion.runs);
    const pIdx = index(poisson.runs);
    const dcIdx = index(dixon.runs);
    const flipIdx = index(flipped.runs);
    const eloIdx = index(elo.runs);
    const dualIdx = index(dual.runs);
    const dualSkipped: Record<string, Record<string, number>> = dual.skipped;
    const eloSkipped: Record<string, Record<string, number>> = {};
    for (const [code, byH] of elo.skipped) eloSkipped[code] = byH.get(h) ?? {};
    const minN = config.minimumEffectiveSampleSize;

    // Persistence rows (validation + test seasons), independent of the reporting perimeter.
    const scope = (code: string) =>
      buildScopeKey({
        competition: code,
        horizon: horizonLabel(h),
        perimeter: MODE,
      });
    for (const { code, row } of pIdx.values())
      persistRows.POISSON.push(toRecord(row, scope(code), row.poisson));
    for (const { code, row } of dcIdx.values())
      if (row.dixonColes)
        persistRows.DIXON_COLES.push(
          toRecord(row, scope(code), row.dixonColes),
        );
    for (const { code, row } of eloIdx.values())
      persistRows.ELO.push(toRecord(row, scope(code), row.probabilities));
    for (const { code, row } of dualIdx.values())
      persistRows.DUAL_TEMPORAL.push(
        toRecord(row, scope(code), row.variants.get(dualKey)!),
      );

    // Constant perimeter on the test seasons.
    const perimeterIds = [...pIdx.keys()]
      .filter((id) => {
        const p = pIdx.get(id)!.row;
        const c = champIdx.get(id)?.row;
        const d = dcIdx.get(id)?.row;
        return (
          test.has(p.seasonLabel) &&
          p.minEffectiveMatches >= minN &&
          c !== undefined &&
          c.minEffectiveMatches >= minN &&
          d !== undefined &&
          d.dixonColes !== null &&
          d.minEffectiveMatches >= minN &&
          eloIdx.has(id) &&
          (dualIdx.get(id)?.row.minEffectiveMatches ?? -1) >= minN
        );
      })
      .sort();

    type Model =
      'CHAMPION_POISSON' | 'POISSON' | 'DIXON_COLES' | 'ELO' | 'DUAL_TEMPORAL';
    const scoredBy: Record<Model, Map<string, Scored>> = {
      CHAMPION_POISSON: new Map(),
      POISSON: new Map(),
      DIXON_COLES: new Map(),
      ELO: new Map(),
      DUAL_TEMPORAL: new Map(),
    };
    const blockOf = new Map<string, string>();
    const codeOf = new Map<string, string>();
    for (const id of perimeterIds) {
      const p = pIdx.get(id)!;
      const g = (r: GoalRow, probs: MarketTriplet) =>
        scoreRow(probs, r.homeGoals, r.awayGoals);
      scoredBy.CHAMPION_POISSON.set(
        id,
        g(champIdx.get(id)!.row, champIdx.get(id)!.row.poisson),
      );
      scoredBy.POISSON.set(id, g(p.row, p.row.poisson));
      scoredBy.DIXON_COLES.set(
        id,
        g(dcIdx.get(id)!.row, dcIdx.get(id)!.row.dixonColes!),
      );
      const e = eloIdx.get(id)!.row;
      scoredBy.ELO.set(id, scoreRow(e.probabilities, e.homeGoals, e.awayGoals));
      const dt = dualIdx.get(id)!.row;
      scoredBy.DUAL_TEMPORAL.set(
        id,
        scoreRow(dt.variants.get(dualKey)!, dt.homeGoals, dt.awayGoals),
      );
      blockOf.set(id, weekBlock(p.row.kickoffAt));
      codeOf.set(id, p.code);
    }
    const models: Model[] = [
      'CHAMPION_POISSON',
      'POISSON',
      'DIXON_COLES',
      'ELO',
      'DUAL_TEMPORAL',
    ];
    const summaryOf = (m: Model, ids: readonly string[]) =>
      summarizeScored(
        ids.map((id) => scoredBy[m].get(id)!),
        m !== 'ELO',
      );
    const byCompetition: Record<string, Record<string, ModelSummary>> = {};
    for (const code of config.competitions) {
      const ids = perimeterIds.filter((id) => codeOf.get(id) === code);
      byCompetition[code] = Object.fromEntries(
        models.map((m) => [m, summaryOf(m, ids)]),
      );
    }
    const overall = Object.fromEntries(
      models.map((m) => [m, summaryOf(m, perimeterIds)]),
    );
    const pairedOn = (
      a: Model,
      b: Model,
      market: 'matchResult' | 'overUnder25' | 'btts',
    ) =>
      comparePaired(
        perimeterIds.map((id) => ({
          block: blockOf.get(id)!,
          lossA: scoredBy[a].get(id)![market]!.logLoss,
          lossB: scoredBy[b].get(id)![market]!.logLoss,
        })),
      );
    const paired: Record<string, PairedComparison> = {
      'POISSON-CHAMPION_POISSON/1X2': pairedOn(
        'POISSON',
        'CHAMPION_POISSON',
        'matchResult',
      ),
      'POISSON-CHAMPION_POISSON/OU25': pairedOn(
        'POISSON',
        'CHAMPION_POISSON',
        'overUnder25',
      ),
      'POISSON-CHAMPION_POISSON/BTTS': pairedOn(
        'POISSON',
        'CHAMPION_POISSON',
        'btts',
      ),
      'DIXON_COLES-POISSON/1X2': pairedOn(
        'DIXON_COLES',
        'POISSON',
        'matchResult',
      ),
      'DIXON_COLES-POISSON/OU25': pairedOn(
        'DIXON_COLES',
        'POISSON',
        'overUnder25',
      ),
      'DIXON_COLES-POISSON/BTTS': pairedOn('DIXON_COLES', 'POISSON', 'btts'),
      'ELO-POISSON/1X2': pairedOn('ELO', 'POISSON', 'matchResult'),
      'ELO-DIXON_COLES/1X2': pairedOn('ELO', 'DIXON_COLES', 'matchResult'),
      'DUAL_TEMPORAL-CHAMPION_POISSON/1X2': pairedOn(
        'DUAL_TEMPORAL',
        'CHAMPION_POISSON',
        'matchResult',
      ),
      'DUAL_TEMPORAL-CHAMPION_POISSON/OU25': pairedOn(
        'DUAL_TEMPORAL',
        'CHAMPION_POISSON',
        'overUnder25',
      ),
      'DUAL_TEMPORAL-CHAMPION_POISSON/BTTS': pairedOn(
        'DUAL_TEMPORAL',
        'CHAMPION_POISSON',
        'btts',
      ),
    };

    // Market references: one series at a time, each on its own subset of the perimeter.
    const series = new Map<
      string,
      {
        operator: string;
        market: 'MATCH_RESULT' | 'OVER_UNDER_2_5';
        phase: string;
      }
    >();
    for (const id of perimeterIds) {
      const ctx = leagues.get(codeOf.get(id)!)!;
      for (const q of ctx.quotes.get(id) ?? []) {
        if (q.market === 'BTTS') continue;
        series.set(`${q.operator}|${q.market}|${q.phase}`, {
          operator: q.operator,
          market: q.market,
          phase: q.phase,
        });
      }
    }
    const market: MarketReferenceLine[] = [...series.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([, s]) => {
        const outcomes =
          s.market === 'MATCH_RESULT'
            ? ['HOME_WIN', 'DRAW', 'AWAY_WIN']
            : ['OVER', 'UNDER'];
        const lossByMethod = new Map<MarginMethod, Map<string, number>>();
        const invalidByMethod = new Map<MarginMethod, number>();
        for (const method of MARGIN_METHODS) {
          const marketLoss = new Map<string, number>();
          let invalid = 0;
          for (const id of perimeterIds) {
            const q = (leagues.get(codeOf.get(id)!)!.quotes.get(id) ?? []).find(
              (x) =>
                x.operator === s.operator &&
                x.market === s.market &&
                x.phase === s.phase,
            );
            if (!q) continue;
            const ref = removeMargin(
              method,
              outcomes.map((o) => q.prices[o]),
              outcomes.length,
            );
            if (!ref.ok) {
              invalid += 1;
              continue;
            }
            const row = pIdx.get(id)!.row;
            const q3 = ref.value.probabilities;
            const sc =
              s.market === 'MATCH_RESULT'
                ? scoreMatchResult(
                    { homeWin: q3[0], draw: q3[1], awayWin: q3[2] },
                    row.homeGoals,
                    row.awayGoals,
                  )
                : scoreBinary(
                    q3[0],
                    q3[1],
                    isOver25(row.homeGoals, row.awayGoals),
                  );
            marketLoss.set(id, sc.logLoss);
          }
          lossByMethod.set(method, marketLoss);
          invalidByMethod.set(method, invalid);
        }
        const reference = lossByMethod.get('MULTIPLICATIVE')!;
        const vsModels: Model[] =
          s.market === 'MATCH_RESULT'
            ? ['POISSON', 'DIXON_COLES', 'ELO']
            : ['POISSON', 'DIXON_COLES'];
        const field =
          s.market === 'MATCH_RESULT' ? 'matchResult' : 'overUnder25';
        return MARGIN_METHODS.map((method) => {
          const marketLoss = lossByMethod.get(method)!;
          const ids = [...marketLoss.keys()].sort();
          const vs = Object.fromEntries(
            vsModels.map((m) => [
              m,
              {
                modelLogLoss: mean(
                  ids.map((id) => scoredBy[m].get(id)![field]!.logLoss),
                ),
                paired: comparePaired(
                  ids.map((id) => ({
                    block: blockOf.get(id)!,
                    lossA: scoredBy[m].get(id)![field]!.logLoss,
                    lossB: marketLoss.get(id)!,
                  })),
                ),
              },
            ]),
          );
          const both = ids.filter((id) => reference.has(id));
          return {
            operator: s.operator,
            market: s.market,
            phase: s.phase,
            method,
            count: ids.length,
            invalid: invalidByMethod.get(method)!,
            marketLogLoss: mean(ids.map((id) => marketLoss.get(id)!)),
            vsMultiplicative:
              method === 'MULTIPLICATIVE'
                ? null
                : comparePaired(
                    both.map((id) => ({
                      block: blockOf.get(id)!,
                      lossA: marketLoss.get(id)!,
                      lossB: reference.get(id)!,
                    })),
                  ),
            vs,
          };
        });
      });

    // Consensus rows: validation + test seasons, every model valid and gated like the perimeter.
    const marketRef = (
      id: string,
      code: string,
      market: 'MATCH_RESULT' | 'OVER_UNDER_2_5',
    ) => {
      const q = (leagues.get(code)!.quotes.get(id) ?? []).find(
        (x) =>
          x.operator === CONSENSUS_MARKET_SERIES.operator &&
          x.market === market &&
          x.phase === CONSENSUS_MARKET_SERIES.phase,
      );
      if (!q) return null;
      const outcomes =
        market === 'MATCH_RESULT'
          ? ['HOME_WIN', 'DRAW', 'AWAY_WIN']
          : ['OVER', 'UNDER'];
      const ref = removeMargin(
        CONSENSUS_MARKET_SERIES.marginMethod,
        outcomes.map((o) => q.prices[o]),
        outcomes.length,
      );
      return ref.ok ? ref.value.probabilities : null;
    };
    const consensusRows: ConsensusRow[] = [];
    for (const [id, { code, row: p }] of pIdx) {
      const d = dcIdx.get(id)?.row;
      const e = eloIdx.get(id)?.row;
      const split = validation.has(p.seasonLabel)
        ? 'VALIDATION'
        : test.has(p.seasonLabel)
          ? 'TEST'
          : null;
      if (
        !split ||
        !d?.dixonColes ||
        !e ||
        p.minEffectiveMatches < minN ||
        d.minEffectiveMatches < minN
      )
        continue;
      consensusRows.push({
        id,
        competition: code,
        split,
        block: weekBlock(p.kickoffAt),
        homeGoals: p.homeGoals,
        awayGoals: p.awayGoals,
        poisson: p.poisson,
        dixonColes: d.dixonColes,
        elo: e.probabilities,
        marketMatchResult: marketRef(id, code, 'MATCH_RESULT'),
        marketOverUnder25: marketRef(id, code, 'OVER_UNDER_2_5'),
      });
    }
    consensusRows.sort((a, b) => (a.id < b.id ? -1 : 1));
    const consensus = evaluateConsensus(consensusRows);
    for (const [id, c] of consensus.predictions) {
      const { code, row } = pIdx.get(id)!;
      if (c.independent)
        persistRows.CONSENSUS_INDEPENDENT.push(
          toRecord(row, scope(code), c.independent),
        );
      if (c.consensus)
        persistRows.CONSENSUS_WITH_MARKET.push(
          toRecord(row, scope(code), c.consensus),
        );
    }

    // Effective sample size trade-off (selected Poisson, test seasons, all admissible rows).
    const testPoisson = [...pIdx.values()].filter(({ row }) =>
      test.has(row.seasonLabel),
    );
    const effectiveSampleSize = config.effectiveSampleSizeReport.map(
      (threshold) => {
        const kept = testPoisson.filter(
          ({ row }) => row.minEffectiveMatches >= threshold,
        );
        return {
          threshold,
          coverage:
            testPoisson.length === 0 ? 0 : kept.length / testPoisson.length,
          poisson: summarizeScored(
            kept.map(({ row }) =>
              scoreRow(row.poisson, row.homeGoals, row.awayGoals),
            ),
            true,
          ),
        };
      },
    );

    // Promoted-team prior ablation on the test seasons (selected Poisson vs flipped prior).
    const ablIds = perimeterIds.filter((id) => {
      const f = flipIdx.get(id)?.row;
      return f !== undefined && f.minEffectiveMatches >= minN;
    });
    const promotedPriorAblationTest = {
      selectedPrior: sel.poisson.config.promotedTeamPrior,
      count: ablIds.length,
      selected: mean(
        ablIds.map((id) => meanGoalLogLoss(scoredBy.POISSON.get(id)!)),
      ),
      flipped: mean(
        ablIds.map((id) => {
          const f = flipIdx.get(id)!.row;
          return meanGoalLogLoss(scoreRow(f.poisson, f.homeGoals, f.awayGoals));
        }),
      ),
    };

    // Dixon-Coles rho diagnostics (selected DC configuration, test seasons).
    const dcTest = [...dcIdx.values()].filter(
      ({ row }) => test.has(row.seasonLabel) && row.rho,
    );
    for (const { code, row } of dcTest) {
      rhoTraces.push({
        matchId: row.matchId,
        competition: code,
        horizonMinutes: h,
        estimatedRho: row.rho!.estimatedRho,
        effectiveRho: row.rho!.effectiveRho,
        rhoWasClamped: row.rho!.rhoWasClamped,
        status: row.rho!.status,
      });
    }
    const status: Record<string, number> = {};
    const failures: Record<string, number> = {};
    const estimates: number[] = [];
    let fits = 0;
    for (const d of Object.values(dixon.diag)) {
      fits += d.fits;
      for (const [k, v] of Object.entries(d.rhoStatus))
        status[k] = (status[k] ?? 0) + v;
      for (const [k, v] of Object.entries(d.rhoFailures))
        failures[k] = (failures[k] ?? 0) + v;
      for (const [k, v] of Object.entries(d.fitFailures))
        failures[`FIT_${k}`] = (failures[`FIT_${k}`] ?? 0) + v;
      estimates.push(...d.estimatedRho);
    }
    estimates.sort((a, b) => a - b);
    const q = (p: number) =>
      estimates.length === 0
        ? null
        : estimates[
            Math.min(estimates.length - 1, Math.floor(p * estimates.length))
          ];

    horizons.push({
      horizonMinutes: h,
      principal: h === config.primaryHorizonMinutes,
      perimeter: perimeterIds.length,
      eloSkipped,
      dualTemporalSkipped: dualSkipped,
      byCompetition,
      overall,
      paired,
      market,
      consensus: consensus.report,
      effectiveSampleSize,
      promotedPriorAblationTest,
      rho: {
        fits,
        status,
        failures,
        clampedShare:
          dcTest.length === 0
            ? null
            : dcTest.filter(({ row }) => row.rho!.rhoWasClamped).length /
              dcTest.length,
        atBoundShare:
          dcTest.length === 0
            ? null
            : dcTest.filter(({ row }) => row.rho!.atBound).length /
              dcTest.length,
        estimatedRhoQuantiles: [0, 0.1, 0.5, 0.9, 1].map(q),
      },
    });
  }

  // --- Manifests and persistence --------------------------------------------------------------
  const datasets = [...leagues.values()].map((l) => l.dataset);
  const datasetSha256 = datasetFingerprint(datasets, deps.hasher);
  const configSha256 = deps.hasher.sha256(canonicalJson(config));
  const selected = (m: 'poisson' | 'dixonColes' | 'elo' | 'dualTemporal') =>
    Object.fromEntries(
      selections.map((s) => [horizonLabel(s.horizonMinutes), s[m].config]),
    );
  const modelSpecs: Record<
    PersistedModel,
    { family: PredictionModel; modelVersion: string; config: unknown }
  > = {
    POISSON: {
      family: 'POISSON',
      modelVersion: POISSON_MODEL_VERSION,
      config: {
        model: 'POISSON',
        selectedByHorizon: selected('poisson'),
        solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
        residualMassLimit: RESIDUAL_MASS_LIMIT,
      },
    },
    DIXON_COLES: {
      family: 'DIXON_COLES',
      modelVersion: DIXON_COLES_VERSION,
      config: {
        model: 'DIXON_COLES',
        xgWeight: 0,
        selectedByHorizon: selected('dixonColes'),
        solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
        residualMassLimit: RESIDUAL_MASS_LIMIT,
      },
    },
    ELO: {
      family: 'ELO',
      modelVersion: ELO_VERSION,
      config: {
        model: 'ELO',
        calibration: 'ORDERED_LOGIT',
        calibrationSolver: {
          version: ORDERED_LOGIT_VERSION,
          ...DEFAULT_ORDERED_LOGIT_SETTINGS,
        },
        selectedByHorizon: selected('elo'),
      },
    },
    // Poisson rates from blended strengths: persisted under the POISSON family, own manifest.
    DUAL_TEMPORAL: {
      family: 'POISSON',
      modelVersion: DUAL_TEMPORAL_VERSION,
      config: {
        model: 'DUAL_TEMPORAL',
        long: config.champion,
        selectedByHorizon: selected('dualTemporal'),
        solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
        residualMassLimit: RESIDUAL_MASS_LIMIT,
      },
    },
    // Consensus series: no CONSENSUS model family in the schema (no migration in Stage 2C);
    // stored under POISSON, identified by model version and manifest, never mixed with Poisson.
    CONSENSUS_INDEPENDENT: {
      family: 'POISSON',
      modelVersion: `${CONSENSUS_VERSION}-independent`,
      config: {
        model: 'CONSENSUS_INDEPENDENT',
        archived: 'independentProbability (calibrated, without market)',
        consensus: CONSENSUS_VERSION,
        members: {
          matchResult: ['POISSON', 'DIXON_COLES', 'ELO'],
          overUnder25: ['POISSON', 'DIXON_COLES'],
          btts: ['POISSON', 'DIXON_COLES'],
        },
        seasonsArchived: 'test',
      },
    },
    CONSENSUS_WITH_MARKET: {
      family: 'POISSON',
      modelVersion: `${CONSENSUS_VERSION}-with-market`,
      config: {
        model: 'CONSENSUS_WITH_MARKET',
        archived: 'consensusProbability (calibrated, with market)',
        consensus: CONSENSUS_VERSION,
        marketSeries: CONSENSUS_MARKET_SERIES,
        members: {
          matchResult: ['POISSON', 'DIXON_COLES', 'ELO', 'MARKET'],
          overUnder25: ['POISSON', 'DIXON_COLES', 'MARKET'],
          btts: 'INDEPENDENT (no market odds in the CSVs)',
        },
        seasonsArchived: 'test',
      },
    },
  };
  const manifests: Record<string, string> = {};
  const persisted: Record<string, { inserted: number; existing: number }> = {};
  for (const model of [
    'POISSON',
    'DIXON_COLES',
    'ELO',
    'DUAL_TEMPORAL',
    'CONSENSUS_INDEPENDENT',
    'CONSENSUS_WITH_MARKET',
  ] as const) {
    const spec = modelSpecs[model];
    const fullConfig = {
      comparison: COMPARISON_VERSION,
      perimeter: MODE,
      validationSeasons: config.validationSeasons,
      testSeasons: config.testSeasons,
      ...(spec.config as object),
    };
    const manifest = buildManifest({
      runKind: 'BACKTEST',
      engineVersion: deps.engineVersion,
      modelVersion: spec.modelVersion,
      config: fullConfig,
      datasets,
      hasher: deps.hasher,
    });
    manifests[model] = manifest.manifestSha256;
    if (deps.persist === false) continue;
    const manifestId = await deps.store.saveManifest(manifest);
    persisted[model] = await deps.store.savePredictions(
      manifestId,
      persistRows[model],
      spec.family,
    );
  }

  return {
    report: {
      version: COMPARISON_VERSION,
      marginRemovalVersion: MARGIN_REMOVAL_VERSION,
      engineVersion: deps.engineVersion,
      datasetSha256,
      configSha256,
      strictPerimeter: {
        admissible: strictAdmissible,
        note: 'OBSERVED results only: empty until results are collected in real time.',
      },
      selections,
      horizons,
      manifests,
      persisted,
      notes: [
        'All metrics on test seasons only; hyperparameters selected per horizon on validation seasons.',
        'ESTIMATED_SIMULATION: estimated availability (kickoff + 150 min) and Europe/London kickoff assumption.',
        'Market references are provider-grouped, not timestamped: descriptive only. CLV is null.',
        'Dixon-Coles cannot change Over/Under 2.5 at fixed rates (tau preserves the low-score mass).',
        'DUAL_TEMPORAL: long scale = champion; eta = 0 is the champion itself. Off-season shrinkage toward the mean (squad turnover) is not implemented: no squad data.',
      ],
    },
    rhoTraces,
  };
}

function toRecord(
  row: {
    matchId: string;
    scheduleVersionId: string;
    decisionAt: number;
    lockAt: number;
  },
  scopeKey: string,
  probabilities: PredictionRecord['probabilities'],
): PredictionRecord {
  return {
    matchId: row.matchId,
    scheduleVersionId: row.scheduleVersionId,
    scopeKey,
    decisionAt: row.decisionAt as PredictionRecord['decisionAt'],
    lockAt: row.lockAt as PredictionRecord['lockAt'],
    probabilities,
  };
}

// Same scope-key convention as the Lot 2 backtest (60 -> "H-1h", 1440 -> "H-24h").
function horizonLabel(minutes: number): string {
  return minutes % 60 === 0 ? `H-${minutes / 60}h` : `H-${minutes}min`;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

/** Keys present in every map, sorted (deterministic perimeter). */
function intersectKeys(maps: readonly Map<string, number>[]): string[] {
  if (maps.length === 0) return [];
  const [first, ...rest] = maps;
  return [...first.keys()].filter((k) => rest.every((m) => m.has(k))).sort();
}
