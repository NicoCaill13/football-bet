import { ResultKind } from '../shared/result-kind';
import { Kickoff, ScheduleStatus } from '../temporal/lock';

/**
 * Provider-independent observation of one fixture from a pre-match calendar source. Live
 * states (in play, half time, extra time, shoot-out) are never represented: adapters drop them.
 */
export interface FixtureObservation {
  /** Provider match identifier as delivered. */
  readonly externalMatchId: string;
  /** Stage code; REGULAR_SEASON for national leagues, provider stage otherwise. */
  readonly stageCode: string;
  readonly homeTeam: { readonly externalId: string; readonly name: string };
  readonly awayTeam: { readonly externalId: string; readonly name: string };
  readonly kickoff: Kickoff;
  readonly status: ScheduleStatus;
  /** True when the provider confirms the kickoff time (not a provisional slot). */
  readonly isConfirmed: boolean;
  /** Regulation-time (90 minutes + stoppage) outcome, only for completed or awarded matches. */
  readonly result: {
    readonly kind: ResultKind;
    readonly homeGoals: number | null;
    readonly awayGoals: number | null;
    /** True after extra time or penalties; the goals above stay the 90-minute score. */
    readonly wentBeyondRegulation: boolean;
  } | null;
}

export interface FixtureAnomaly {
  readonly externalMatchId: string | null;
  readonly code: string;
  readonly detail: string;
}
