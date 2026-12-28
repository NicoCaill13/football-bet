import { seasonStartYear } from '../../domain/history/season';
import {
  EloConfig,
  EloEvent,
  EloRunner,
  sortEloEvents,
} from '../../domain/model/elo';
import {
  effectiveInstant,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import {
  fitOrderedLogit,
  OrderedLogit,
  OrderedLogitError,
  predictOrderedLogit,
} from '../../domain/model/ordered-logit';
import { Instant } from '../../domain/shared/instant';
import { Result } from '../../domain/shared/result';
import { AvailabilityMode } from '../../domain/temporal/availability';
import { MatchResultProbabilities } from '../ports/prediction-store';

export type EloPass = (
  target: LeagueMatchRecord,
  decisionAt: Instant,
) => MatchResultProbabilities | string;

export interface EloForecaster {
  /**
   * A pass over decisions in non-decreasing time order. The forecast, or the reason
   * ELO_CALIBRATION_<error> when the rolling calibration failed.
   */
  pass(): EloPass;
  /** Number of distinct calibrations computed so far. */
  calibrations(): number;
}

/**
 * Elo 1X2 of one league: ratings and rolling ordered-logit calibration on the results available
 * at the decision instant, the first season excluded from the calibration. Calibrations are
 * cached by the number of applied results and shared between passes. Backtests and production
 * share this code.
 */
export function createEloForecaster(
  records: readonly LeagueMatchRecord[],
  mode: AvailabilityMode,
  config: EloConfig,
  /**
   * Temporal bootstrap: multiplicity of each rating-eligible result (k copies of the update;
   * k = 0 leaves it out). Hyperparameters stay fixed; ratings and the rolling ordered-logit
   * calibration are re-estimated. Default: 1 for every result.
   */
  multiplicity?: (record: LeagueMatchRecord) => number,
): EloForecaster {
  const events: EloEvent[] = [];
  let firstSeason = Infinity;
  for (const r of records) {
    firstSeason = Math.min(firstSeason, seasonStartYear(r.seasonLabel));
    if (!r.result || !r.eligibleForRating) continue;
    const at = effectiveInstant(r.result, mode);
    if (at === null) continue;
    const copies = multiplicity ? multiplicity(r) : 1;
    if (copies <= 0) continue;
    events.push({
      matchId: r.matchId,
      seasonLabel: r.seasonLabel,
      homeTeamId: r.homeTeamId,
      awayTeamId: r.awayTeamId,
      homeGoals: r.result.homeGoals,
      awayGoals: r.result.awayGoals,
      availableAt: at,
      kickoffAt: r.schedule.scheduledKickoffAt,
      ...(copies === 1 ? {} : { copies }),
    });
  }
  const sorted = sortEloEvents(events);
  const cache = new Map<number, Result<OrderedLogit, OrderedLogitError>>();
  return {
    calibrations: () => cache.size,
    pass() {
      const runner = new EloRunner(config, sorted);
      return (target, decisionAt) => {
        runner.advanceTo(decisionAt);
        let calibration = cache.get(runner.appliedCount);
        if (!calibration) {
          calibration = fitOrderedLogit(
            runner.pairs.filter(
              (p) => seasonStartYear(p.seasonLabel) > firstSeason,
            ),
          );
          cache.set(runner.appliedCount, calibration);
        }
        if (!calibration.ok) return `ELO_CALIBRATION_${calibration.error}`;
        return predictOrderedLogit(
          calibration.value,
          runner.ratingFor(target.homeTeamId, target.seasonLabel) -
            runner.ratingFor(target.awayTeamId, target.seasonLabel),
        );
      };
    },
  };
}
