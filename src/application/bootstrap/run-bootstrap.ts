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
import { LeagueDataset } from '../ports/league-data-source';
import { MatchResultProbabilities } from '../ports/prediction-store';
import { tally } from '../../domain/shared/tally';

// v2: Kish N_eff counts bootstrap copies, Elo re-estimated per draw, per-match exclusion causes.
export const BOOTSTRAP_RUN_VERSION = 'bootstrap-run-v2';
export type BootstrapMarket = 'MATCH_RESULT' | 'OVER_UNDER_2_5' | 'BTTS';
const MARKETS: readonly BootstrapMarket[] = [
  'MATCH_RESULT',
  'OVER_UNDER_2_5',
  'BTTS',
];
const MODE = 'ESTIMATED_SIMULATION' as const;

/**
 * Frozen choices from the champion / challenger comparison (spec 9.2): goal-model and Elo
 * hyperparameters, consensus weights and output calibration (independent kind). Sporting
 * parameters (Poisson, Dixon-Coles rho, Elo ratings and their rolling ordered-logit calibration)
 * are re-estimated in each draw.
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

/** Why a match of the test perimeter is left out of a draw's evaluation. */
export type ExclusionCause =
  'NO_GOAL_MODEL_PREDICTION' | 'NO_DIXON_COLES' | 'NO_ELO' | 'NEFF_BELOW_MIN';
export const EXCLUSION_CAUSES: readonly ExclusionCause[] = [
  'NO_GOAL_MODEL_PREDICTION',
  'NO_DIXON_COLES',
  'NO_ELO',
  'NEFF_BELOW_MIN',
];

export interface DrawResult {
  readonly gains: DrawGains;
  readonly probabilities: DrawProbabilities;
  /**
   * Rows predicted by the goal model but left out, by matchId (first failing check in the order
   * Dixon-Coles, Elo, N_eff). A base match absent from both maps had no goal-model prediction.
   */
  readonly excluded: ReadonlyMap<string, ExclusionCause>;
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
    return { code: d.competitionCode, records: d.records, timeline };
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
  excluded: Map<string, ExclusionCause>;
} {
  const { frozen } = ctx;
  const gains: DrawGains = {};
  const probabilities: DrawProbabilities = new Map();
  const excluded = new Map<string, ExclusionCause>();
  const perimeter: Record<string, number> = {};
  const seasons = new Set(frozen.testSeasons);
  for (const league of ctx.leagues) {
    const eloRows =
      runElo({
        timeline: league.timeline,
        records: league.records,
        config: frozen.elo,
        horizonsMinutes: [frozen.horizonMinutes],
        seasons,
        multiplicity,
      }).rows.get(frozen.horizonMinutes) ?? [];
    const eloById = new Map<string, MatchResultProbabilities>(
      eloRows.map((r) => [r.matchId, r.probabilities]),
    );
    const rows =
      runGoalModels({
        timeline: league.timeline,
        records: league.records,
        config: frozen.goalModel,
        horizonsMinutes: [frozen.horizonMinutes],
        seasons,
        multiplicity,
      }).rows.get(frozen.horizonMinutes) ?? [];
    const sums: Record<BootstrapMarket, { ref: number; cand: number }> = {
      MATCH_RESULT: { ref: 0, cand: 0 },
      OVER_UNDER_2_5: { ref: 0, cand: 0 },
      BTTS: { ref: 0, cand: 0 },
    };
    let n = 0;
    for (const row of rows) {
      const elo = eloById.get(row.matchId);
      const dixonColes = row.dixonColes;
      if (!dixonColes) {
        excluded.set(row.matchId, 'NO_DIXON_COLES');
        continue;
      }
      if (!elo) {
        excluded.set(row.matchId, 'NO_ELO');
        continue;
      }
      if (row.minEffectiveMatches < frozen.minimumEffectiveSampleSize) {
        excluded.set(row.matchId, 'NEFF_BELOW_MIN');
        continue;
      }
      n++;
      const captured: number[] = [];
      for (const market of MARKETS) {
        const pool = frozen.independent[market];
        const mixed = mixProbabilities(
          pool.sources.map((s) =>
            vector(market, s, row.poisson, dixonColes, elo),
          ),
          pool.weights,
        );
        const candidate = applyCalibration(mixed, pool.calibration);
        if (market !== 'BTTS') captured.push(...candidate);
        sums[market].ref += logLoss(
          market,
          vector(market, 'POISSON', row.poisson, dixonColes, elo),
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
  return { gains, perimeter, probabilities, excluded };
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
  const { gains, perimeter, probabilities, excluded } = evaluate(
    ctx,
    (r) => weights.get(weekBlock(r.schedule.scheduledKickoffAt)) ?? 0,
  );
  for (const code of Object.keys(gains))
    if (perimeter[code] < 0.9 * ctx.basePerimeter[code])
      gains[code] = { MATCH_RESULT: null, OVER_UNDER_2_5: null, BTTS: null };
  return { gains, probabilities, excluded };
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
  /**
   * Per competition: mean evaluated perimeter over the draws (the gain is computed on it) and
   * the draw-match exclusions of base-perimeter matches by cause.
   */
  readonly perimeterByDraw: Readonly<
    Record<
      string,
      {
        readonly base: number;
        readonly meanEvaluated: number;
        readonly minEvaluated: number;
        readonly exclusions: Readonly<Record<ExclusionCause, number>>;
      }
    >
  >;
  /**
   * Base-perimeter matches by number of draws in which they were evaluated, in bins of 50
   * ("0-49", ..., "300") plus the count below the success floor and at 0 successes.
   */
  readonly matchSuccesses: {
    readonly histogram: Readonly<Record<string, number>>;
    readonly belowFloor: number;
    readonly zero: number;
  };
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
  const codeOf = new Map<string, string>();
  for (const { code, records } of ctx.leagues)
    for (const r of records) codeOf.set(r.matchId, code);
  const perimeterByDraw: Record<
    string,
    {
      base: number;
      meanEvaluated: number;
      minEvaluated: number;
      exclusions: Record<ExclusionCause, number>;
    }
  > = {};
  for (const { code } of ctx.leagues)
    perimeterByDraw[code] = {
      base: ctx.basePerimeter[code],
      meanEvaluated: 0,
      minEvaluated: Infinity,
      exclusions: Object.fromEntries(
        EXCLUSION_CAUSES.map((c) => [c, 0]),
      ) as Record<ExclusionCause, number>,
    };
  for (const d of draws) {
    const evaluated: Record<string, number> = {};
    for (const matchId of ctx.baseProbabilities.keys()) {
      const code = codeOf.get(matchId)!;
      if (d.probabilities.has(matchId)) tally(evaluated, code);
      else
        perimeterByDraw[code].exclusions[
          d.excluded.get(matchId) ?? 'NO_GOAL_MODEL_PREDICTION'
        ] += 1;
    }
    for (const { code } of ctx.leagues) {
      const e = evaluated[code] ?? 0;
      perimeterByDraw[code].meanEvaluated += e / draws.length;
      perimeterByDraw[code].minEvaluated = Math.min(
        perimeterByDraw[code].minEvaluated,
        e,
      );
    }
  }
  const histogram: Record<string, number> = {};
  let belowFloor = 0;
  let zero = 0;
  for (const matchId of ctx.baseProbabilities.keys()) {
    const successes = draws.filter((d) => d.probabilities.has(matchId)).length;
    const lo = Math.min(Math.floor(successes / 50) * 50, draws.length);
    const bin =
      lo + 49 >= draws.length ? `${lo}-${draws.length}` : `${lo}-${lo + 49}`;
    histogram[bin] = (histogram[bin] ?? 0) + 1;
    if (successes < criterion.minimumSuccesses) belowFloor++;
    if (successes === 0) zero++;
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
    perimeterByDraw,
    matchSuccesses: { histogram, belowFloor, zero },
    notes: [
      'Frozen per draw: hyperparameters (goal model, Elo k / HFA / regression), consensus weights and output calibration (spec 9.2); the dispersion is conditional on these choices.',
      'Re-estimated per draw: Poisson, Dixon-Coles rho, Elo ratings (a result of a week drawn k times is applied k times in a row) and the rolling ordered-logit Elo calibration.',
      'Kish N_eff under resampling counts k copies of weight w: (sum k w)^2 / sum k w^2.',
      'The gain of a draw is computed on its evaluated perimeter; perimeterByDraw reports how far it falls below the base perimeter and why.',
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
  /** Draws in which the match was left out, by cause (only non-zero causes). */
  readonly exclusions: Readonly<Partial<Record<ExclusionCause, number>>>;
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
    const exclusions: Partial<Record<ExclusionCause, number>> = {};
    for (const d of draws) {
      const p = d.probabilities.get(matchId);
      if (p) p.forEach((x, k) => samples[k].push(x));
      else {
        const cause = d.excluded.get(matchId) ?? 'NO_GOAL_MODEL_PREDICTION';
        tally(exclusions, cause);
      }
    }
    const successes = samples[0].length;
    out.set(matchId, {
      probabilities: base,
      successes,
      exclusions,
      prudent: samples.map((xs) =>
        successes >= criterion.minimumSuccesses
          ? lowerQuantile(xs, criterion.quantile)
          : null,
      ),
    });
  }
  return out;
}
