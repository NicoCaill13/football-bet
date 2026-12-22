import { Instant, MS_PER_DAY } from '../shared/instant';
import { ResultKind } from '../shared/result-kind';
import { KickoffPrecision, ScheduleStatus } from '../temporal/lock';
import { OutcomeCode } from './history-row';

/**
 * Change detection for append-only histories: a new version is written only when the observed
 * content differs from the latest version. Re-importing identical content writes nothing.
 */
export interface ScheduleFacts {
  readonly scheduledKickoffAt: Instant;
  readonly kickoffPrecision: KickoffPrecision;
  readonly status: ScheduleStatus;
  readonly isConfirmed: boolean;
  readonly isNeutralVenue: boolean;
}

export function scheduleChanged(
  latest: ScheduleFacts | null,
  incoming: ScheduleFacts,
): boolean {
  return (
    latest === null ||
    latest.scheduledKickoffAt !== incoming.scheduledKickoffAt ||
    latest.kickoffPrecision !== incoming.kickoffPrecision ||
    latest.status !== incoming.status ||
    latest.isConfirmed !== incoming.isConfirmed ||
    latest.isNeutralVenue !== incoming.isNeutralVenue
  );
}

export interface ResultFacts {
  readonly kind: ResultKind;
  readonly homeGoals: number | null;
  readonly awayGoals: number | null;
}

export function resultChanged(
  latest: ResultFacts | null,
  incoming: ResultFacts,
): boolean {
  return (
    latest === null ||
    latest.kind !== incoming.kind ||
    latest.homeGoals !== incoming.homeGoals ||
    latest.awayGoals !== incoming.awayGoals
  );
}

export type Prices = Readonly<Partial<Record<OutcomeCode, string>>>;

/** Prices are normalized decimal strings: equality is exact string equality per outcome. */
export function pricesChanged(
  latest: Prices | null,
  incoming: Prices,
): boolean {
  if (latest === null) {
    return true;
  }
  const keys = new Set([...Object.keys(latest), ...Object.keys(incoming)]);
  for (const key of keys) {
    if (latest[key as OutcomeCode] !== incoming[key as OutcomeCode]) {
      return true;
    }
  }
  return false;
}

export function nextVersion(latest: number | null): number {
  return latest === null ? 1 : latest + 1;
}

/**
 * Historical schedules have no contemporaneous collection. Their availability is ESTIMATED at
 * kickoff minus 7 days: a conservative assumption (league fixtures are known far earlier) that
 * keeps backtests usable, never presented as an observed instant.
 */
export const ESTIMATED_SCHEDULE_LEAD_DAYS = 7;

export function estimateScheduleAvailableAt(kickoffAt: Instant): Instant {
  return (kickoffAt - ESTIMATED_SCHEDULE_LEAD_DAYS * MS_PER_DAY) as Instant;
}
