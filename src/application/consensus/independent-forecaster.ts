import { applyCalibration } from '../../domain/consensus/output-calibration';
import { mixProbabilities } from '../../domain/consensus/simplex-weights';
import {
  buildLeagueTimeline,
  collectedBy,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import { createEloForecaster, EloPass } from '../forecast/elo-forecaster';
import { createGoalForecaster } from '../forecast/goal-forecaster';
import { MatchResultProbabilities } from '../ports/prediction-store';
import {
  ConsensusMember,
  ConsensusPool,
  ConsensusSettings,
} from './consensus-settings';

/** Decisions must come in non-decreasing time order (Elo replays results forward). */
export type IndependentForecaster = (
  target: LeagueMatchRecord,
  decisionAt: Instant,
) => MarketProbabilities | string;

/**
 * Calibrated consensus without odds for one league. Every member is required: when one is
 * missing the match gets a reason and no forecast, never another model in its place.
 */
export function createIndependentForecaster(input: {
  readonly records: readonly LeagueMatchRecord[];
  readonly mode: AvailabilityMode;
  readonly settings: ConsensusSettings;
}): IndependentForecaster {
  const { records, mode, settings } = input;
  const goals = createGoalForecaster(
    buildLeagueTimeline(records, mode),
    settings.goalModel,
  );
  const elo =
    mode === 'PRODUCTION'
      ? productionElo(records, settings)
      : createEloForecaster(records, mode, settings.elo).pass();
  return (target, decisionAt) => {
    const goal = goals.forecast(target, decisionAt);
    if (typeof goal === 'string') return goal;
    if (goal.minEffectiveMatches < settings.minimumEffectiveSampleSize)
      return 'INSUFFICIENT_EFFECTIVE_SAMPLE';
    if (!goal.dixonColes) return 'DIXON_COLES_UNAVAILABLE';
    const rating = elo(target, decisionAt);
    if (typeof rating === 'string') return rating;
    return combineMembers(settings, goal.poisson, goal.dixonColes, rating);
  };
}

/**
 * Elo depends on the order of the results. In PRODUCTION the usable instant of a result is its
 * collection, and a whole history imported in one day would be replayed in no meaningful order.
 * So the results collected by T are selected first, then replayed at the instant they became
 * available, as in the evaluation.
 */
function productionElo(
  records: readonly LeagueMatchRecord[],
  settings: ConsensusSettings,
): EloPass {
  let current: { at: Instant; forecast: EloPass } | null = null;
  return (target, decisionAt) => {
    if (current?.at !== decisionAt)
      current = {
        at: decisionAt,
        forecast: createEloForecaster(
          collectedBy(records, decisionAt),
          'ESTIMATED_SIMULATION',
          settings.elo,
        ).pass(),
      };
    return current.forecast(target, decisionAt);
  };
}

/** Linear pool, then calibration, market by market. */
export function combineMembers(
  settings: ConsensusSettings,
  poisson: MarketProbabilities,
  dixonColes: MarketProbabilities,
  elo: MatchResultProbabilities,
): MarketProbabilities {
  const [homeWin, draw, awayWin] = pool(settings.matchResult, {
    POISSON: matchResultOf(poisson),
    DIXON_COLES: matchResultOf(dixonColes),
    ELO: matchResultOf(elo),
  });
  const [over25, under25] = pool(settings.overUnder25, {
    POISSON: [poisson.over25, poisson.under25],
    DIXON_COLES: [dixonColes.over25, dixonColes.under25],
  });
  const [bttsYes, bttsNo] = pool(settings.btts, {
    POISSON: [poisson.bttsYes, poisson.bttsNo],
    DIXON_COLES: [dixonColes.bttsYes, dixonColes.bttsNo],
  });
  return { homeWin, draw, awayWin, over25, under25, bttsYes, bttsNo };
}

const matchResultOf = (p: MatchResultProbabilities): readonly number[] => [
  p.homeWin,
  p.draw,
  p.awayWin,
];

function pool(
  { weights, calibration }: ConsensusPool,
  members: Partial<Record<ConsensusMember, readonly number[]>>,
): number[] {
  const probabilities: (readonly number[])[] = [];
  const used: number[] = [];
  for (const member of Object.keys(weights) as ConsensusMember[]) {
    const p = members[member];
    if (!p) throw new Error(`Consensus member ${member} gives no such market.`);
    probabilities.push(p);
    used.push(weights[member] as number);
  }
  return applyCalibration(mixProbabilities(probabilities, used), calibration);
}
