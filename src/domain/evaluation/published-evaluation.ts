import { reliabilityCurve, ReliabilityBin } from '../consensus/reliability';
import {
  isBttsYes,
  isOver25,
  Score,
  scoreBinary,
  scoreMatchResult,
} from '../model/metrics';
import { MarketProbabilities } from '../model/score-matrix';
import { Instant } from '../shared/instant';
import { ResultKind } from '../shared/result-kind';
import { ScheduleStatus } from '../temporal/lock';
import { comparePaired, PairedComparison } from './paired-comparison';

/** Below these sizes the figures are shown without any verdict. */
export const MIN_EVALUATED_MATCHES = 100;
export const MIN_EVALUATED_WEEKS = 8;
/** Fewer known results than this give no baseline. */
export const MIN_BASELINE_RESULTS = 100;
const SIGNIFICANT_Z = 2;

export type ExclusionReason =
  | 'NOT_SCHEDULED'
  | 'SCHEDULE_CHANGED'
  | 'NOT_KICKED_OFF'
  | 'AWAITING_RESULT'
  | 'NOT_ELIGIBLE';

export interface FinalResult {
  readonly kind: ResultKind;
  readonly eligibleForEvaluation: boolean;
}

export const isEvaluable = (result: FinalResult): boolean =>
  result.kind === 'REGULATION_FINAL' && result.eligibleForEvaluation;

/**
 * First reason that keeps a published prediction out of the evaluation, or null. Kickoffs are
 * compared, not schedule versions: a new version at the same kickoff changes nothing.
 */
export function exclusionReason(input: {
  readonly predictedKickoffAt: Instant;
  readonly latestSchedule: {
    readonly status: ScheduleStatus;
    readonly scheduledKickoffAt: Instant;
  };
  readonly latestResult: FinalResult | null;
  readonly now: Instant;
}): ExclusionReason | null {
  const { latestSchedule, latestResult } = input;
  if (latestSchedule.status !== 'SCHEDULED') return 'NOT_SCHEDULED';
  if (latestSchedule.scheduledKickoffAt !== input.predictedKickoffAt)
    return 'SCHEDULE_CHANGED';
  if (input.now < latestSchedule.scheduledKickoffAt) return 'NOT_KICKED_OFF';
  if (!latestResult) return 'AWAITING_RESULT';
  return isEvaluable(latestResult) ? null : 'NOT_ELIGIBLE';
}

export const EVALUATED_MARKETS = [
  'MATCH_RESULT',
  'OVER_UNDER_2_5',
  'BTTS',
] as const;
export type EvaluatedMarket = (typeof EVALUATED_MARKETS)[number];

/** A 1X2-only model has no goal market. */
export type ForecastProbabilities = Pick<
  MarketProbabilities,
  'homeWin' | 'draw' | 'awayWin'
> &
  Partial<MarketProbabilities>;

/** One forecast on one market, scored on the observed outcome. */
export interface ScoredForecast extends Score {
  /** Time block of the standard errors. */
  readonly block: string;
  readonly probabilities: readonly number[];
  /** Index of the observed outcome in probabilities. */
  readonly outcome: number;
  /** Log-Loss the forecast announces for itself: its entropy. */
  readonly expectedLogLoss: number;
  /** 1 when the most likely outcome occurred, 1/k when k outcomes tie, otherwise 0. */
  readonly accuracy: number;
  /** Null without a usable baseline. */
  readonly baselineLogLoss: number | null;
}

interface MarketView {
  readonly probabilities: readonly number[];
  readonly outcome: number;
  readonly score: Score;
}

function marketView(
  market: EvaluatedMarket,
  p: ForecastProbabilities,
  h: number,
  a: number,
): MarketView | null {
  if (market === 'MATCH_RESULT')
    return {
      probabilities: [p.homeWin, p.draw, p.awayWin],
      outcome: h > a ? 0 : h === a ? 1 : 2,
      score: scoreMatchResult(p, h, a),
    };
  const [yes, no, observed] =
    market === 'OVER_UNDER_2_5'
      ? [p.over25, p.under25, isOver25(h, a)]
      : [p.bttsYes, p.bttsNo, isBttsYes(h, a)];
  if (yes === undefined || no === undefined) return null;
  return {
    probabilities: [yes, no],
    outcome: observed ? 0 : 1,
    score: scoreBinary(yes, no, observed),
  };
}

/** Every probability in (0, 1]: neither the Log-Loss nor the entropy can then be infinite. */
const isScorable = (probabilities: readonly number[]): boolean =>
  probabilities.every((p) => p > 0 && p <= 1);

/**
 * Null when the model does not forecast this market. A null probability is refused, never
 * clipped nor skipped: the database forbids it, and skipping it would hide the worst error.
 * A baseline with an outcome never seen is not usable, and gives no comparison.
 */
export function scoreForecast(
  market: EvaluatedMarket,
  input: {
    readonly forecast: ForecastProbabilities;
    readonly baseline: MarketProbabilities | null;
    readonly homeGoals: number;
    readonly awayGoals: number;
    readonly block: string;
  },
): ScoredForecast | null {
  const { homeGoals, awayGoals, block } = input;
  const view = marketView(market, input.forecast, homeGoals, awayGoals);
  if (!view) return null;
  const { probabilities, outcome, score } = view;
  if (!isScorable(probabilities))
    throw new RangeError(
      `Probabilities outside (0, 1] on ${market}: ${probabilities.join(', ')}.`,
    );
  const baseline =
    input.baseline && marketView(market, input.baseline, homeGoals, awayGoals);
  const best = Math.max(...probabilities);
  return {
    ...score,
    block,
    probabilities,
    outcome,
    expectedLogLoss: -probabilities.reduce((s, p) => s + p * Math.log(p), 0),
    accuracy:
      probabilities[outcome] === best
        ? 1 / probabilities.filter((p) => p === best).length
        : 0,
    baselineLogLoss:
      baseline && isScorable(baseline.probabilities)
        ? baseline.score.logLoss
        : null,
  };
}

export type BaselineVerdict =
  | 'SAMPLE_TOO_SMALL'
  | 'BETTER_THAN_BASELINE'
  | 'WORSE_THAN_BASELINE'
  | 'INCONCLUSIVE';
export type DriftVerdict =
  'SAMPLE_TOO_SMALL' | 'DRIFT_DETECTED' | 'NO_DRIFT_DETECTED';

export interface MarketEvaluation {
  readonly count: number;
  readonly weeks: number;
  readonly logLoss: number;
  readonly brier: number;
  readonly accuracy: number;
  /** On the forecasts that have a baseline only: see gain.count. */
  readonly baselineLogLoss: number | null;
  /** Model minus baseline Log-Loss: negative means the model is better. */
  readonly gain: PairedComparison;
  readonly verdict: BaselineVerdict;
  /** Observed minus announced Log-Loss: positive means worse than the model claims. */
  readonly confidenceGap: PairedComparison;
  readonly drift: DriftVerdict;
}

const isLargeEnough = (c: PairedComparison): boolean =>
  c.count >= MIN_EVALUATED_MATCHES && c.blocks >= MIN_EVALUATED_WEEKS;

export function baselineVerdict(gain: PairedComparison): BaselineVerdict {
  if (!isLargeEnough(gain)) return 'SAMPLE_TOO_SMALL';
  if (gain.z === null || Math.abs(gain.z) < SIGNIFICANT_Z)
    return 'INCONCLUSIVE';
  return gain.z < 0 ? 'BETTER_THAN_BASELINE' : 'WORSE_THAN_BASELINE';
}

export type ChallengerVerdict =
  | 'SAMPLE_TOO_SMALL'
  | 'CHALLENGER_BETTER'
  | 'REFERENCE_BETTER'
  | 'INCONCLUSIVE';

/** On challenger minus reference Log-Loss, same thresholds as the baseline verdict. */
export function challengerVerdict(gap: PairedComparison): ChallengerVerdict {
  if (!isLargeEnough(gap)) return 'SAMPLE_TOO_SMALL';
  if (gap.z === null || Math.abs(gap.z) < SIGNIFICANT_Z) return 'INCONCLUSIVE';
  return gap.z < 0 ? 'CHALLENGER_BETTER' : 'REFERENCE_BETTER';
}

export function driftVerdict(gap: PairedComparison): DriftVerdict {
  if (!isLargeEnough(gap)) return 'SAMPLE_TOO_SMALL';
  return gap.z !== null && gap.z >= SIGNIFICANT_Z
    ? 'DRIFT_DETECTED'
    : 'NO_DRIFT_DETECTED';
}

/** Null without any forecast, so that an empty group never shows a figure. */
export function summarizeMarket(
  forecasts: readonly ScoredForecast[],
): MarketEvaluation | null {
  if (forecasts.length === 0) return null;
  const mean = (values: readonly number[]) =>
    values.reduce((s, v) => s + v, 0) / values.length;
  const compared = forecasts.flatMap(({ block, logLoss, baselineLogLoss }) =>
    baselineLogLoss === null
      ? []
      : [{ block, lossA: logLoss, lossB: baselineLogLoss }],
  );
  const gain = comparePaired(compared);
  const confidenceGap = comparePaired(
    forecasts.map((f) => ({
      block: f.block,
      lossA: f.logLoss,
      lossB: f.expectedLogLoss,
    })),
  );
  return {
    count: forecasts.length,
    weeks: confidenceGap.blocks,
    logLoss: mean(forecasts.map((f) => f.logLoss)),
    brier: mean(forecasts.map((f) => f.brier)),
    accuracy: mean(forecasts.map((f) => f.accuracy)),
    baselineLogLoss:
      compared.length === 0 ? null : mean(compared.map((c) => c.lossB)),
    gain,
    verdict: baselineVerdict(gain),
    confidenceGap,
    drift: driftVerdict(confidenceGap),
  };
}

/** 1X2: the three outcomes, one against the rest. Two-way markets: "over" / "yes" only. */
export const calibrationCurve = (
  forecasts: readonly ScoredForecast[],
): ReliabilityBin[] =>
  reliabilityCurve(
    forecasts.map(({ probabilities, outcome }) => ({
      probabilities:
        probabilities.length === 2 ? probabilities.slice(0, 1) : probabilities,
      outcome,
    })),
  );
