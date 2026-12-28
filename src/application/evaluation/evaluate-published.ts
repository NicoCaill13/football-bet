import { ReliabilityBin } from '../../domain/consensus/reliability';
import {
  comparePaired,
  PairedComparison,
  weekBlock,
} from '../../domain/evaluation/paired-comparison';
import {
  calibrationCurve,
  ChallengerVerdict,
  challengerVerdict,
  EVALUATED_MARKETS,
  EvaluatedMarket,
  exclusionReason,
  ExclusionReason,
  isEvaluable,
  MarketEvaluation,
  MIN_BASELINE_RESULTS,
  ScoredForecast,
  scoreForecast,
  summarizeMarket,
} from '../../domain/evaluation/published-evaluation';
import { outcomeFrequencies } from '../../domain/model/metrics';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import { tally } from '../../domain/shared/tally';
import {
  EvaluationReader,
  OfficialPrediction,
  ResultVersion,
} from '../ports/evaluation-reader';

export type MarketEvaluations = Readonly<
  Record<EvaluatedMarket, MarketEvaluation | null>
>;

export interface ExcludedMatch {
  readonly matchId: string;
  readonly competitionCode: string;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly predictedKickoffAt: Instant;
  readonly reason: ExclusionReason;
}

export interface Coverage {
  /** First kickoff counted: --from, or the first published match. Null without either. */
  readonly from: Instant | null;
  /** Evaluable results of the period, forecast or not. */
  readonly finished: number;
  readonly evaluated: number;
  readonly excluded: number;
  readonly notPublished: number;
}

/** Models are never pooled: each match counts at most once in a block. */
export interface ModelEvaluation {
  readonly model: string;
  readonly published: number;
  readonly evaluated: number;
  readonly correctedResults: number;
  readonly estimatedAvailability: number;
  readonly excluded: Readonly<Partial<Record<ExclusionReason, number>>>;
  /** Without their probabilities. */
  readonly excludedMatches: readonly ExcludedMatch[];
  readonly coverage: Coverage;
  readonly driftDetected: boolean;
  readonly global: MarketEvaluations;
  readonly byCompetition: Readonly<Record<string, MarketEvaluations>>;
  readonly bySeason: Readonly<Record<string, MarketEvaluations>>;
  readonly byModelVersion: Readonly<Record<string, MarketEvaluations>>;
  readonly recent: Readonly<Record<string, MarketEvaluations>>;
  readonly calibration: Readonly<
    Record<EvaluatedMarket, readonly ReliabilityBin[]>
  >;
}

/** Reference and challenger on the matches evaluated for both. Never a choice of model. */
export interface PublishedPair {
  readonly reference: string;
  readonly challenger: string;
  readonly common: number;
  /** Evaluated for one model only, left out of the comparison. */
  readonly referenceOnly: number;
  readonly challengerOnly: number;
  /** Common matches forecast more than an hour apart: not the same information. */
  readonly differentDecisionTime: number;
  /** Challenger minus reference Log-Loss: negative means the challenger is better. */
  readonly markets: Readonly<
    Record<
      EvaluatedMarket,
      { readonly gap: PairedComparison; readonly verdict: ChallengerVerdict }
    >
  >;
}

export interface PublishedEvaluationReport {
  readonly checkedAt: Instant;
  readonly competitions: readonly string[];
  readonly from: Instant | null;
  readonly to: Instant | null;
  readonly driftDetected: boolean;
  readonly models: readonly ModelEvaluation[];
  /** Null unless both models have a published match in the window. */
  readonly comparison: PublishedPair | null;
}

const RECENT_DAYS = [30, 90];
const REFERENCE = 'POISSON';
const CHALLENGER = 'CONSENSUS_INDEPENDENT';
const SAME_DECISION_MS = MS_PER_DAY / 24;

interface EvaluatedMatch {
  readonly prediction: OfficialPrediction;
  readonly result: ResultVersion;
  readonly forecasts: Readonly<Record<EvaluatedMarket, ScoredForecast | null>>;
}

type Baseline = (
  competitionCode: string,
  decisionAt: Instant,
) => MarketProbabilities | null;

const byMarket = <T>(
  of: (market: EvaluatedMarket) => T,
): Record<EvaluatedMarket, T> => ({
  MATCH_RESULT: of('MATCH_RESULT'),
  OVER_UNDER_2_5: of('OVER_UNDER_2_5'),
  BTTS: of('BTTS'),
});

/** Published pre-match predictions against final results. Aggregates only, nothing is written. */
export async function evaluatePublished(deps: {
  readonly reader: EvaluationReader;
  readonly competitions: readonly string[];
  /** Kickoff window [from, to). */
  readonly from: Instant | null;
  readonly to: Instant | null;
}): Promise<PublishedEvaluationReport> {
  const { from, to, competitions } = deps;
  const { now, predictions, results } = await deps.reader.read(competitions);
  const inWindow = (kickoffAt: Instant) =>
    (from === null || kickoffAt >= from) && (to === null || kickoffAt < to);
  const baseline = createBaseline(results);
  // Versions come in ascending order: the last one wins.
  const latestResults = new Map(results.map((r) => [r.matchId, r]));
  const finished = [...latestResults.values()].filter(
    (r) => isEvaluable(r) && r.latestKickoffAt <= now,
  );
  const published = predictions.filter((p) =>
    inWindow(p.latestSchedule.scheduledKickoffAt),
  );
  const evaluatedOf = new Map<string, readonly EvaluatedMatch[]>();
  const models = [...new Set(published.map((p) => p.model))]
    .sort()
    .map((model) => {
      const { evaluation, evaluated } = evaluateModel(
        model,
        published.filter((p) => p.model === model),
        { now, from, to, baseline, latestResults, finished },
      );
      evaluatedOf.set(model, evaluated);
      return evaluation;
    });
  const reference = evaluatedOf.get(REFERENCE);
  const challenger = evaluatedOf.get(CHALLENGER);
  return {
    checkedAt: now,
    competitions,
    from,
    to,
    driftDetected: models.some((m) => m.driftDetected),
    models,
    comparison:
      reference && challenger ? comparePublished(reference, challenger) : null,
  };
}

function comparePublished(
  reference: readonly EvaluatedMatch[],
  challenger: readonly EvaluatedMatch[],
): PublishedPair {
  const byMatch = new Map(reference.map((m) => [m.prediction.matchId, m]));
  const pairs = challenger.flatMap((c) => {
    const r = byMatch.get(c.prediction.matchId);
    return r ? [{ r, c }] : [];
  });
  const compare = (market: EvaluatedMarket) => {
    const gap = comparePaired(
      pairs.flatMap(({ r, c }) => {
        const [a, b] = [c.forecasts[market], r.forecasts[market]];
        return a && b
          ? [{ block: b.block, lossA: a.logLoss, lossB: b.logLoss }]
          : [];
      }),
    );
    return { gap, verdict: challengerVerdict(gap) };
  };
  return {
    reference: REFERENCE,
    challenger: CHALLENGER,
    common: pairs.length,
    referenceOnly: reference.length - pairs.length,
    challengerOnly: challenger.length - pairs.length,
    differentDecisionTime: pairs.filter(
      ({ r, c }) =>
        Math.abs(r.prediction.decisionAt - c.prediction.decisionAt) >
        SAME_DECISION_MS,
    ).length,
    markets: {
      MATCH_RESULT: compare('MATCH_RESULT'),
      OVER_UNDER_2_5: compare('OVER_UNDER_2_5'),
      BTTS: compare('BTTS'),
    },
  };
}

function evaluateModel(
  model: string,
  published: readonly OfficialPrediction[],
  ctx: {
    readonly now: Instant;
    readonly from: Instant | null;
    readonly to: Instant | null;
    readonly baseline: Baseline;
    readonly latestResults: ReadonlyMap<string, ResultVersion>;
    readonly finished: readonly ResultVersion[];
  },
): {
  readonly evaluation: ModelEvaluation;
  readonly evaluated: readonly EvaluatedMatch[];
} {
  const evaluated: EvaluatedMatch[] = [];
  const excludedMatches: ExcludedMatch[] = [];
  const excluded: Partial<Record<ExclusionReason, number>> = {};
  for (const prediction of published) {
    const result = ctx.latestResults.get(prediction.matchId) ?? null;
    const reason = exclusionReason({
      predictedKickoffAt: prediction.predictedKickoffAt,
      latestSchedule: prediction.latestSchedule,
      latestResult: result,
      now: ctx.now,
    });
    if (reason !== null) {
      tally(excluded, reason);
      const { matchId, competitionCode, homeTeam, awayTeam } = prediction;
      const { predictedKickoffAt } = prediction;
      excludedMatches.push({
        matchId,
        competitionCode,
        homeTeam,
        awayTeam,
        predictedKickoffAt,
        reason,
      });
      continue;
    }
    evaluated.push(scoreMatch(prediction, result!, ctx.baseline));
  }

  const global = summarize(evaluated);
  const groupBy = (key: (p: OfficialPrediction) => string) => {
    const keys = [...new Set(evaluated.map((m) => key(m.prediction)))].sort();
    return Object.fromEntries(
      keys.map((k) => [
        k,
        summarize(evaluated.filter((m) => key(m.prediction) === k)),
      ]),
    );
  };
  const end = ctx.to === null ? ctx.now : Math.min(ctx.now, ctx.to);
  const evaluation: ModelEvaluation = {
    model,
    published: published.length,
    evaluated: evaluated.length,
    correctedResults: evaluated.filter((m) => m.result.version > 1).length,
    estimatedAvailability: evaluated.filter(
      (m) => m.result.availabilityEstimated,
    ).length,
    excluded,
    excludedMatches,
    coverage: coverageOf(published, evaluated.length, ctx),
    driftDetected: EVALUATED_MARKETS.some(
      (market) => global[market]?.drift === 'DRIFT_DETECTED',
    ),
    global,
    byCompetition: groupBy((p) => p.competitionCode),
    bySeason: groupBy((p) => p.seasonLabel),
    byModelVersion: groupBy((p) => p.modelVersion),
    recent: Object.fromEntries(
      RECENT_DAYS.map((days) => [
        `last ${days} days`,
        summarize(
          evaluated.filter(
            (m) => m.prediction.predictedKickoffAt >= end - days * MS_PER_DAY,
          ),
        ),
      ]),
    ),
    calibration: byMarket((market) =>
      calibrationCurve(forecastsOf(evaluated, market)),
    ),
  };
  return { evaluation, evaluated };
}

function scoreMatch(
  prediction: OfficialPrediction,
  result: ResultVersion,
  baseline: Baseline,
): EvaluatedMatch {
  const input = {
    forecast: prediction.probabilities,
    baseline: baseline(prediction.competitionCode, prediction.decisionAt),
    // An evaluable result always has both scores (database constraint).
    homeGoals: result.homeGoals!,
    awayGoals: result.awayGoals!,
    block: weekBlock(prediction.predictedKickoffAt),
  };
  return {
    prediction,
    result,
    forecasts: byMarket((market) => scoreForecast(market, input)),
  };
}

const forecastsOf = (
  matches: readonly EvaluatedMatch[],
  market: EvaluatedMarket,
): ScoredForecast[] => matches.flatMap((m) => m.forecasts[market] ?? []);

const summarize = (matches: readonly EvaluatedMatch[]): MarketEvaluations =>
  byMarket((market) => summarizeMarket(forecastsOf(matches, market)));

/**
 * Finished matches of the period, whether forecast or not. Without --from the period starts at
 * the first published match: older results could not have been forecast.
 */
function coverageOf(
  published: readonly OfficialPrediction[],
  evaluated: number,
  ctx: {
    readonly from: Instant | null;
    readonly to: Instant | null;
    readonly finished: readonly ResultVersion[];
  },
): Coverage {
  const kickoffs = published.map((p) => p.latestSchedule.scheduledKickoffAt);
  const from =
    ctx.from ??
    kickoffs.reduce<Instant | null>(
      (min, k) => (min === null || k < min ? k : min),
      null,
    );
  const finished = ctx.finished.filter(
    (r) =>
      from !== null &&
      r.latestKickoffAt >= from &&
      (ctx.to === null || r.latestKickoffAt < ctx.to),
  );
  const publishedIds = new Set(published.map((p) => p.matchId));
  const notPublished = finished.filter(
    (r) => !publishedIds.has(r.matchId),
  ).length;
  return {
    from,
    finished: finished.length,
    evaluated,
    excluded: finished.length - notPublished - evaluated,
    notPublished,
  };
}

/**
 * Outcome frequencies of the competition, from what was known strictly before the decision: for
 * each match, its last version available by then. A later correction is not used.
 */
function createBaseline(results: readonly ResultVersion[]): Baseline {
  const cache = new Map<string, MarketProbabilities | null>();
  return (competitionCode, decisionAt) => {
    const key = `${competitionCode}|${decisionAt}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const known = new Map<string, ResultVersion>();
    for (const r of results)
      if (r.competitionCode === competitionCode && r.availableAt < decisionAt)
        known.set(r.matchId, r);
    const scores = [...known.values()].flatMap(
      ({ kind, homeGoals, awayGoals }) =>
        kind === 'REGULATION_FINAL' && homeGoals !== null && awayGoals !== null
          ? [{ homeGoals, awayGoals }]
          : [],
    );
    const value =
      scores.length < MIN_BASELINE_RESULTS ? null : outcomeFrequencies(scores);
    cache.set(key, value);
    return value;
  };
}
