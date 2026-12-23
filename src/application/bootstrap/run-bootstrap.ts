import {
  bootstrapVerdict,
  lowerQuantile,
  BootstrapCriterion,
  BootstrapSummary,
  TEMPORAL_BOOTSTRAP_VERSION,
  weekMultiplicities,
} from '../../domain/bootstrap/temporal-bootstrap';
import { applyCalibration } from '../../domain/consensus/output-calibration';
import { mixProbabilities } from '../../domain/consensus/simplex-weights';
import { weekBlock } from '../../domain/evaluation/paired-comparison';
import { EloConfig } from '../../domain/model/elo';
import {
  buildLeagueTimeline,
  effectiveInstant,
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  isBttsYes,
  isOver25,
  scoreBinary,
  scoreMatchResult,
} from '../../domain/model/metrics';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { runElo } from '../comparison/elo-model';
import { GoalModelConfig, runGoalModels } from '../comparison/goal-models';
import {
  LeagueDataset,
  MatchResultProbabilities,
} from '../ports/backtest-store';

export const BOOTSTRAP_RUN_VERSION = 'bootstrap-run-v1';
export type BootstrapMarket = 'MATCH_RESULT' | 'OVER_UNDER_2_5' | 'BTTS';
const MARKETS: readonly BootstrapMarket[] = [
  'MATCH_RESULT',
  'OVER_UNDER_2_5',
  'BTTS',
];
const MODE = 'ESTIMATED_SIMULATION' as const;

/**
 * Frozen choices from the champion / challenger comparison (spec 9.2): goal-model and Elo
 * hyperparameters, consensus weights and output calibration (independent kind). Only sporting
 * parameters (Poisson, Dixon-Coles rho) are re-estimated in each draw.
 */
export interface FrozenChoices {
  readonly goalModel: GoalModelConfig;
  readonly elo: EloConfig;
  readonly minimumEffectiveSampleSize: number;
  readonly horizonMinutes: number;
  readonly testSeasons: readonly string[];
  readonly independent: Readonly<
    Record<
      BootstrapMarket,
      {
        readonly sources: readonly ('POISSON' | 'DIXON_COLES' | 'ELO')[];
        readonly weights: readonly number[];
        readonly calibration: readonly number[];
      }
    >
  >;
}

export interface BootstrapContext {
  readonly frozen: FrozenChoices;
  readonly leagues: readonly {
    readonly code: string;
    readonly records: readonly LeagueMatchRecord[];
    readonly timeline: LeagueTimeline;
    readonly elo: ReadonlyMap<string, MatchResultProbabilities>;
  }[];
  /** Sorted UTC weeks holding at least one goal-model training result (all competitions). */
  readonly weeks: readonly string[];
  /** Base perimeter size per competition (all multiplicities 1). */
  readonly basePerimeter: Readonly<Record<string, number>>;
  /** Base (unresampled) candidate probabilities; empty in workers. */
  readonly baseProbabilities: DrawProbabilities;
}

/** Per competition and market: Log-Loss gain of the candidate over the reference, or null. */
export type DrawGains = Record<string, Record<BootstrapMarket, number | null>>;

/** Candidate probabilities [home, draw, away, over 2.5, under 2.5] by matchId. */
export type DrawProbabilities = Map<string, readonly number[]>;

export interface DrawResult {
  readonly gains: DrawGains;
  readonly probabilities: DrawProbabilities;
}

/** Order of the captured outcomes (markets with odds in the CSVs). */
export const CAPTURED_OUTCOMES = [
  { market: 'MATCH_RESULT', outcome: 'HOME_WIN' },
  { market: 'MATCH_RESULT', outcome: 'DRAW' },
  { market: 'MATCH_RESULT', outcome: 'AWAY_WIN' },
  { market: 'OVER_UNDER_2_5', outcome: 'OVER' },
  { market: 'OVER_UNDER_2_5', outcome: 'UNDER' },
] as const;

export function prepareBootstrap(
  datasets: readonly LeagueDataset[],
  frozen: FrozenChoices,
  /** Known base perimeter (workers receive it from the coordinator); computed otherwise. */
  basePerimeter?: Readonly<Record<string, number>>,
): BootstrapContext {
  const test = new Set(frozen.testSeasons);
  const weeks = new Set<string>();
  const leagues = datasets.map((d) => {
    const timeline = buildLeagueTimeline(d.records, MODE);
    for (const r of d.records)
      if (
        r.result &&
        r.eligibleForGoalModel &&
        effectiveInstant(r.result, MODE) !== null
      )
        weeks.add(weekBlock(r.schedule.scheduledKickoffAt));
    const eloRows =
      runElo({
        timeline,
        records: d.records,
        config: frozen.elo,
        horizonsMinutes: [frozen.horizonMinutes],
        seasons: test,
      }).rows.get(frozen.horizonMinutes) ?? [];
    return {
      code: d.competitionCode,
      records: d.records,
      timeline,
      elo: new Map(eloRows.map((r) => [r.matchId, r.probabilities])),
    };
  });
  const base = { frozen, leagues, weeks: [...weeks].sort() };
  if (basePerimeter)
    return { ...base, basePerimeter, baseProbabilities: new Map() };
  const identity = evaluate(base, () => 1);
  return {
    ...base,
    basePerimeter: identity.perimeter,
    baseProbabilities: identity.probabilities,
  };
}

function vector(
  market: BootstrapMarket,
  source: 'POISSON' | 'DIXON_COLES' | 'ELO',
  p: MarketProbabilities,
  d: MarketProbabilities,
  e: MatchResultProbabilities,
): number[] {
  const m = source === 'POISSON' ? p : source === 'DIXON_COLES' ? d : null;
  if (market === 'MATCH_RESULT') {
    const x = m ?? e;
    return [x.homeWin, x.draw, x.awayWin];
  }
  if (!m) throw new Error('Elo joins 1X2 only.');
  return market === 'OVER_UNDER_2_5'
    ? [m.over25, m.under25]
    : [m.bttsYes, m.bttsNo];
}

function logLoss(
  market: BootstrapMarket,
  q: readonly number[],
  hg: number,
  ag: number,
) {
  if (market === 'MATCH_RESULT')
    return scoreMatchResult(
      { homeWin: q[0], draw: q[1], awayWin: q[2] },
      hg,
      ag,
    ).logLoss;
  const yes =
    market === 'OVER_UNDER_2_5' ? isOver25(hg, ag) : isBttsYes(hg, ag);
  return scoreBinary(q[0], q[1], yes).logLoss;
}

function evaluate(
  ctx: Omit<BootstrapContext, 'basePerimeter' | 'baseProbabilities'>,
  multiplicity: (r: LeagueMatchRecord) => number,
): {
  gains: DrawGains;
  perimeter: Record<string, number>;
  probabilities: DrawProbabilities;
} {
  const { frozen } = ctx;
  const gains: DrawGains = {};
  const probabilities: DrawProbabilities = new Map();
  const perimeter: Record<string, number> = {};
  for (const league of ctx.leagues) {
    const rows =
      runGoalModels({
        timeline: league.timeline,
        records: league.records,
        config: frozen.goalModel,
        horizonsMinutes: [frozen.horizonMinutes],
        seasons: new Set(frozen.testSeasons),
        multiplicity,
      }).rows.get(frozen.horizonMinutes) ?? [];
    const sums: Record<BootstrapMarket, { ref: number; cand: number }> = {
      MATCH_RESULT: { ref: 0, cand: 0 },
      OVER_UNDER_2_5: { ref: 0, cand: 0 },
      BTTS: { ref: 0, cand: 0 },
    };
    let n = 0;
    for (const row of rows) {
      const elo = league.elo.get(row.matchId);
      if (
        !row.dixonColes ||
        !elo ||
        row.minEffectiveMatches < frozen.minimumEffectiveSampleSize
      )
        continue;
      n++;
      const captured: number[] = [];
      for (const market of MARKETS) {
        const pool = frozen.independent[market];
        const mixed = mixProbabilities(
          pool.sources.map((s) =>
            vector(market, s, row.poisson, row.dixonColes!, elo),
          ),
          pool.weights,
        );
        const candidate = applyCalibration(mixed, pool.calibration);
        if (market !== 'BTTS') captured.push(...candidate);
        sums[market].ref += logLoss(
          market,
          vector(market, 'POISSON', row.poisson, row.dixonColes, elo),
          row.homeGoals,
          row.awayGoals,
        );
        sums[market].cand += logLoss(
          market,
          candidate,
          row.homeGoals,
          row.awayGoals,
        );
      }
      probabilities.set(row.matchId, captured);
    }
    perimeter[league.code] = n;
    gains[league.code] = Object.fromEntries(
      MARKETS.map((m) => [
        m,
        n === 0 ? null : (sums[m].ref - sums[m].cand) / n,
      ]),
    ) as Record<BootstrapMarket, number | null>;
  }
  return { gains, perimeter, probabilities };
}

/**
 * One bootstrap draw: week multiplicities from (seed, index), sporting parameters re-estimated,
 * frozen consensus and calibration applied; the gain is Log-Loss(Poisson) - Log-Loss(independent
 * calibrated consensus) on the test perimeter. A competition fails the draw (null) when its
 * evaluated perimeter falls below 90 % of the base perimeter (fits lost to the resampling).
 */
export function runBootstrapDraw(
  ctx: BootstrapContext,
  seed: number,
  index: number,
): DrawResult {
  const weights = weekMultiplicities(ctx.weeks, seed, index);
  const { gains, perimeter, probabilities } = evaluate(
    ctx,
    (r) => weights.get(weekBlock(r.schedule.scheduledKickoffAt)) ?? 0,
  );
  for (const code of Object.keys(gains))
    if (perimeter[code] < 0.9 * ctx.basePerimeter[code])
      gains[code] = { MATCH_RESULT: null, OVER_UNDER_2_5: null, BTTS: null };
  return { gains, probabilities };
}

export interface BootstrapReport {
  readonly version: string;
  readonly bootstrapVersion: string;
  readonly criterion: BootstrapCriterion;
  readonly candidate: 'CONSENSUS_INDEPENDENT_CALIBRATED';
  readonly reference: 'POISSON';
  readonly weeks: number;
  readonly basePerimeter: Readonly<Record<string, number>>;
  readonly results: Readonly<
    Record<string, Readonly<Record<BootstrapMarket, BootstrapSummary>>>
  >;
  readonly notes: readonly string[];
}

/** Verdicts from draws given in index order (any worker split gives the same array). */
export function summarizeBootstrap(
  ctx: BootstrapContext,
  draws: readonly DrawResult[],
  criterion: BootstrapCriterion,
): BootstrapReport {
  const results: Record<string, Record<BootstrapMarket, BootstrapSummary>> = {};
  for (const { code } of ctx.leagues) {
    const byMarket = {} as Record<BootstrapMarket, BootstrapSummary>;
    for (const m of MARKETS)
      byMarket[m] = bootstrapVerdict(
        draws.map((d) => d.gains[code][m]),
        criterion,
      );
    results[code] = byMarket;
  }
  return {
    version: BOOTSTRAP_RUN_VERSION,
    bootstrapVersion: TEMPORAL_BOOTSTRAP_VERSION,
    criterion,
    candidate: 'CONSENSUS_INDEPENDENT_CALIBRATED',
    reference: 'POISSON',
    weeks: ctx.weeks.length,
    basePerimeter: ctx.basePerimeter,
    results,
    notes: [
      'Frozen per draw: hyperparameters, Elo ratings and calibration, consensus weights and output calibration (spec 9.2); the dispersion is conditional on these choices.',
      'Elo ratings are not re-estimated (sequential ratings have no weighted-likelihood form here); Poisson and Dixon-Coles rho are.',
      'Kish N_eff under resampling uses multiplied weights (more conservative than counting copies).',
    ],
  };
}

/** Reads the frozen choices of a comparison report (selection and consensus at one horizon). */
export function frozenChoicesFromReport(
  report: {
    readonly selections: readonly {
      readonly horizonMinutes: number;
      readonly poisson: { readonly config: unknown };
      readonly elo: { readonly config: unknown };
    }[];
    readonly horizons: readonly {
      readonly horizonMinutes: number;
      readonly consensus: {
        readonly markets: readonly {
          readonly market: string;
          readonly fits: readonly {
            readonly kind: string;
            readonly sources: readonly string[];
            readonly weights: Readonly<Record<string, number>> | null;
            readonly calibration: readonly number[] | null;
          }[];
        }[];
      };
    }[];
  },
  settings: {
    readonly horizonMinutes: number;
    readonly testSeasons: readonly string[];
    readonly minimumEffectiveSampleSize: number;
  },
): FrozenChoices {
  const selection = report.selections.find(
    (s) => s.horizonMinutes === settings.horizonMinutes,
  );
  const horizon = report.horizons.find(
    (h) => h.horizonMinutes === settings.horizonMinutes,
  );
  if (!selection || !horizon)
    throw new Error('Horizon missing in the comparison report.');
  const independent = {} as Record<
    BootstrapMarket,
    FrozenChoices['independent'][BootstrapMarket]
  >;
  for (const market of MARKETS) {
    const fit = horizon.consensus.markets
      .find((m) => m.market === market)
      ?.fits.find((f) => f.kind === 'INDEPENDENT');
    if (!fit || !fit.weights || !fit.calibration)
      throw new Error(`No frozen independent consensus for ${market}.`);
    independent[market] = {
      sources: fit.sources as ('POISSON' | 'DIXON_COLES' | 'ELO')[],
      weights: fit.sources.map((s) => fit.weights![s]),
      calibration: fit.calibration,
    };
  }
  return {
    goalModel: selection.poisson.config as GoalModelConfig,
    elo: selection.elo.config as EloConfig,
    minimumEffectiveSampleSize: settings.minimumEffectiveSampleSize,
    horizonMinutes: settings.horizonMinutes,
    testSeasons: settings.testSeasons,
    independent,
  };
}

export interface PrudentEntry {
  readonly probabilities: readonly number[];
  readonly prudent: readonly (number | null)[];
  readonly successes: number;
}

/**
 * Prudent probability Plow per match and captured outcome (spec 10.4): the lower quantile q of
 * the bootstrap distribution of the final probability, defined only when the match was evaluated
 * in at least minimumSuccesses draws; null otherwise (decision SKIP).
 */
export function prudentProbabilities(
  ctx: BootstrapContext,
  draws: readonly DrawResult[],
  criterion: BootstrapCriterion,
): Map<string, PrudentEntry> {
  const out = new Map<string, PrudentEntry>();
  for (const [matchId, base] of ctx.baseProbabilities) {
    const samples = base.map(() => [] as number[]);
    for (const d of draws) {
      const p = d.probabilities.get(matchId);
      if (p) p.forEach((x, k) => samples[k].push(x));
    }
    const successes = samples[0].length;
    out.set(matchId, {
      probabilities: base,
      successes,
      prudent: samples.map((xs) =>
        successes >= criterion.minimumSuccesses
          ? lowerQuantile(xs, criterion.quantile)
          : null,
      ),
    });
  }
  return out;
}
