import { seasonStartYear } from '../../domain/history/season';
import {
  EloConfig,
  EloEvent,
  EloRunner,
  sortEloEvents,
} from '../../domain/model/elo';
import {
  decisionFor,
  effectiveInstant,
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  fitOrderedLogit,
  OrderedLogit,
  predictOrderedLogit,
} from '../../domain/model/ordered-logit';

/** Skipped decisions by horizon (minutes) and reason. */
export type EloSkips = Map<number, Record<string, number>>;
import { Instant } from '../../domain/shared/instant';
import { MatchResultProbabilities } from '../ports/backtest-store';

export interface EloRow {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly kickoffAt: Instant;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly scheduleVersionId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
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
  const events: EloEvent[] = [];
  let firstSeason = Infinity;
  for (const r of input.records) {
    firstSeason = Math.min(firstSeason, seasonStartYear(r.seasonLabel));
    if (!r.result || !r.eligibleForRating) continue;
    const at = effectiveInstant(r.result, mode);
    if (at === null) continue;
    const copies = input.multiplicity ? input.multiplicity(r) : 1;
    if (copies <= 0) continue;
    events.push({
      matchId: r.matchId,
      seasonLabel: r.seasonLabel,
      homeTeamId: r.homeTeamId,
      awayTeamId: r.awayTeamId,
      homeGoals: r.result.homeGoals,
      awayGoals: r.result.awayGoals,
      availableAt: at,
      ...(copies === 1 ? {} : { copies }),
    });
  }
  const sorted = sortEloEvents(events);
  const calibrations = new Map<
    number,
    { readonly model: OrderedLogit | null; readonly error: string | null }
  >();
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
        const d = decisionFor(r, horizon, mode);
        if (!d.ok) {
          skip[d.reason] = (skip[d.reason] ?? 0) + 1;
          return [];
        }
        return [{ r, d }];
      })
      .sort(
        (x, y) =>
          x.d.decisionAt - y.d.decisionAt ||
          (x.r.matchId < y.r.matchId ? -1 : 1),
      );
    const runner = new EloRunner(input.config, sorted);
    const out: EloRow[] = [];
    for (const { r, d } of decided) {
      runner.advanceTo(d.decisionAt);
      const n = runner.appliedCount;
      let calibration = calibrations.get(n);
      if (calibration === undefined) {
        const pairs = runner.pairs.filter(
          (p) => seasonStartYear(p.seasonLabel) > firstSeason,
        );
        const fit = fitOrderedLogit(pairs);
        calibration = fit.ok
          ? { model: fit.value, error: null }
          : { model: null, error: fit.error };
        calibrations.set(n, calibration);
      }
      if (!calibration.model || !r.result) {
        const reason = `ELO_CALIBRATION_${calibration.error ?? 'NO_RESULT'}`;
        skip[reason] = (skip[reason] ?? 0) + 1;
        continue;
      }
      const diff =
        runner.ratingFor(r.homeTeamId, r.seasonLabel) -
        runner.ratingFor(r.awayTeamId, r.seasonLabel);
      out.push({
        matchId: r.matchId,
        seasonLabel: r.seasonLabel,
        kickoffAt: r.schedule.scheduledKickoffAt,
        decisionAt: d.decisionAt,
        lockAt: d.lockAt,
        scheduleVersionId: r.schedule.versionId,
        homeGoals: r.result.homeGoals,
        awayGoals: r.result.awayGoals,
        probabilities: predictOrderedLogit(calibration.model, diff),
      });
    }
    rows.set(horizon, out);
  }
  return { rows, skipped, calibrations: calibrations.size };
}
