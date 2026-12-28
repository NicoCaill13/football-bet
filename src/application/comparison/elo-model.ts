import { EloConfig } from '../../domain/model/elo';
import {
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import { tally } from '../../domain/shared/tally';
import { createEloForecaster } from '../forecast/elo-forecaster';
import { evaluatedMatch, EvaluatedMatch } from '../forecast/evaluated-rows';
import { MatchResultProbabilities } from '../ports/prediction-store';

/** Skipped decisions by horizon (minutes) and reason. */
export type EloSkips = Map<number, Record<string, number>>;

export interface EloRow extends EvaluatedMatch {
  readonly probabilities: MatchResultProbabilities;
}

/**
 * Elo 1X2 for one league and one configuration. Ratings use rating-eligible results in the order
 * of their availability; the 1X2 distribution comes from an ordered logit on the rating
 * difference WITHOUT HFA (the cut points absorb home advantage: no double counting), fitted on
 * the (pre-match difference, outcome) pairs available at T, excluding the first (warm-up) season
 * of the league history. Each calibration is a cold-start fit of the pairs alone (independent of
 * evaluation order); calibrations are cached by the number of applied results. A failed
 * calibration skips the decision with reason ELO_CALIBRATION_<error>, reported per horizon.
 */
export function runElo(input: {
  readonly timeline: LeagueTimeline;
  readonly records: readonly LeagueMatchRecord[];
  readonly config: EloConfig;
  readonly horizonsMinutes: readonly number[];
  readonly seasons: ReadonlySet<string>;
  /** Restricts the predicted matches; every record still feeds the ratings. Default: all. */
  readonly isTarget?: (record: LeagueMatchRecord) => boolean;
  /**
   * Temporal bootstrap: multiplicity of each rating-eligible result (k copies of the update;
   * k = 0 leaves it out). Hyperparameters stay fixed; ratings and the rolling ordered-logit
   * calibration are re-estimated. Default: 1 for every result.
   */
  readonly multiplicity?: (record: LeagueMatchRecord) => number;
}): {
  rows: Map<number, EloRow[]>;
  skipped: EloSkips;
  calibrations: number;
} {
  const mode = input.timeline.mode;
  const forecaster = createEloForecaster(
    input.records,
    mode,
    input.config,
    input.multiplicity,
  );
  const skipped: EloSkips = new Map();
  const rows = new Map<number, EloRow[]>();

  for (const horizon of input.horizonsMinutes) {
    const skip: Record<string, number> = {};
    skipped.set(horizon, skip);
    const decided = input.records
      .filter(
        (r) =>
          input.seasons.has(r.seasonLabel) && (input.isTarget?.(r) ?? true),
      )
      .flatMap((r) => {
        const d = evaluatedMatch(r, horizon, mode);
        if (!d.ok) {
          tally(skip, d.reason);
          return [];
        }
        return [{ r, match: d.match }];
      })
      .sort(
        (x, y) =>
          x.match.decisionAt - y.match.decisionAt ||
          (x.r.matchId < y.r.matchId ? -1 : 1),
      );
    const forecast = forecaster.pass();
    const out: EloRow[] = [];
    for (const { r, match } of decided) {
      const probabilities = forecast(r, match.decisionAt);
      if (typeof probabilities === 'string') tally(skip, probabilities);
      else out.push({ ...match, probabilities });
    }
    rows.set(horizon, out);
  }
  return { rows, skipped, calibrations: forecaster.calibrations() };
}
