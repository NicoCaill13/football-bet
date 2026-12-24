import {
  decisionFor,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { Instant } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';

/** Identity, decision and observed score of a played match, common to every model evaluation. */
export interface EvaluatedMatch {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly kickoffAt: Instant;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly scheduleVersionId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export type MatchDecision =
  | { readonly ok: true; readonly match: EvaluatedMatch }
  | { readonly ok: false; readonly reason: string };

/** Decision of a played match at a horizon; the reason when it cannot be evaluated. */
export function evaluatedMatch(
  target: LeagueMatchRecord,
  horizonMinutes: number,
  mode: AvailabilityMode,
): MatchDecision {
  const decision = decisionFor(target, horizonMinutes, mode);
  if (!decision.ok) return decision;
  if (!target.result) return { ok: false, reason: 'NO_RESULT' };
  return {
    ok: true,
    match: {
      matchId: target.matchId,
      seasonLabel: target.seasonLabel,
      kickoffAt: target.schedule.scheduledKickoffAt,
      decisionAt: decision.decisionAt,
      lockAt: decision.lockAt,
      scheduleVersionId: target.schedule.versionId,
      homeGoals: target.result.homeGoals,
      awayGoals: target.result.awayGoals,
    },
  };
}

/**
 * Rows of one model for the requested seasons, by horizon and in match id order. `forecast`
 * returns the part of the row that belongs to the model, or the reason why there is none.
 */
export function evaluateSeasons<F extends object>(input: {
  readonly records: readonly LeagueMatchRecord[];
  readonly seasons: ReadonlySet<string>;
  readonly horizonsMinutes: readonly number[];
  readonly mode: AvailabilityMode;
  readonly onSkip: (reason: string) => void;
  readonly forecast: (
    target: LeagueMatchRecord,
    decisionAt: Instant,
  ) => F | string;
}): Map<number, (EvaluatedMatch & F)[]> {
  const targets = input.records
    .filter((r) => input.seasons.has(r.seasonLabel))
    .sort((a, b) => (a.matchId < b.matchId ? -1 : 1));
  const rows = new Map<number, (EvaluatedMatch & F)[]>();
  for (const horizon of input.horizonsMinutes) {
    const out: (EvaluatedMatch & F)[] = [];
    for (const target of targets) {
      const decision = evaluatedMatch(target, horizon, input.mode);
      if (!decision.ok) {
        input.onSkip(decision.reason);
        continue;
      }
      const forecast = input.forecast(target, decision.match.decisionAt);
      if (typeof forecast === 'string') input.onSkip(forecast);
      else out.push({ ...decision.match, ...forecast });
    }
    rows.set(horizon, out);
  }
  return rows;
}
