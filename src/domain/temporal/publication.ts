import { Instant, MS_PER_MINUTE } from '../shared/instant';
import { err, ok, Result } from '../shared/result';
import {
  checkPublicationAdmissibility,
  PublicationRejection as LockRejection,
  ScheduleForPublication,
} from './lock';

export const DEFAULT_MAX_TASK_DELAY_MINUTES = 10;

export interface PublicationPolicy {
  readonly lockBeforeKickoffMinutes: number;
  /** A computation older than this (decisionAt vs database clock) is a delayed task. */
  readonly maxTaskDelayMinutes: number;
}

export type PublicationRejection =
  LockRejection | 'STALE_SCHEDULE' | 'STALE_TASK' | 'DECISION_IN_FUTURE';

/**
 * Pre-match publication decision, evaluated INSIDE the publishing transaction with the locked
 * latest schedule and the database clock (never the application clock):
 * - the prediction must have been computed on the latest schedule version;
 * - the computation must not be a delayed task (now - decisionAt <= maxTaskDelay);
 * - the schedule must be admissible and now < lockAt (strict), even if computed in time.
 */
export function decidePublication(input: {
  readonly usedScheduleVersionId: string;
  readonly latestScheduleVersionId: string;
  readonly latestSchedule: ScheduleForPublication;
  readonly decisionAt: Instant;
  readonly databaseNow: Instant;
  readonly policy: PublicationPolicy;
}): Result<{ readonly lockAt: Instant }, PublicationRejection> {
  if (input.usedScheduleVersionId !== input.latestScheduleVersionId) {
    return err('STALE_SCHEDULE');
  }
  if (input.decisionAt > input.databaseNow) {
    return err('DECISION_IN_FUTURE');
  }
  if (
    input.databaseNow - input.decisionAt >
    input.policy.maxTaskDelayMinutes * MS_PER_MINUTE
  ) {
    return err('STALE_TASK');
  }
  const admissible = checkPublicationAdmissibility(
    input.latestSchedule,
    input.databaseNow,
    input.policy.lockBeforeKickoffMinutes,
  );
  if (!admissible.ok) return admissible;
  if (!(input.decisionAt < admissible.value.lockAt)) return err('LOCKED');
  return ok({ lockAt: admissible.value.lockAt });
}
