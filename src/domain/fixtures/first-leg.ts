import { StageFormat } from '../competition/season-format';
import { Instant } from '../shared/instant';

/** A match of one stage of one season. Goals are regulation time (90 minutes). */
export interface StageMatch {
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly scheduledKickoffAt: Instant;
  readonly result: {
    readonly homeGoals: number;
    readonly awayGoals: number;
  } | null;
}

/** First-leg goals seen from the return match: home = team hosting the return. */
export interface FirstLegScore {
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export type FirstLeg =
  | { readonly status: 'NOT_A_RETURN' }
  | { readonly status: 'RESULT_UNKNOWN' }
  | { readonly status: 'KNOWN'; readonly score: FirstLegScore };

/**
 * First leg of a two-legged tie, expressed for the teams of the return (home and away inverted,
 * spec 4.4). It is context only: it is never added to predicted goals. `known` must hold only
 * what was available at the decision instant; this function does no availability check.
 */
export function firstLegOf(
  target: StageMatch,
  stage: StageFormat,
  known: readonly StageMatch[],
): FirstLeg {
  if (stage.kind !== 'TWO_LEGGED') return { status: 'NOT_A_RETURN' };
  const first = known.find(
    (m) =>
      m.homeTeamId === target.awayTeamId &&
      m.awayTeamId === target.homeTeamId &&
      m.scheduledKickoffAt < target.scheduledKickoffAt,
  );
  if (!first) return { status: 'NOT_A_RETURN' };
  if (!first.result) return { status: 'RESULT_UNKNOWN' };
  return {
    status: 'KNOWN',
    score: {
      homeGoals: first.result.awayGoals,
      awayGoals: first.result.homeGoals,
    },
  };
}
