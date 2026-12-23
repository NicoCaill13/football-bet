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

export type RestitutionRejection = 'SUPERSEDED' | 'EXPIRED' | 'WITHDRAWN';

/**
 * Restitution check, run on EVERY read with the database clock: a published prediction may be
 * shown only while it was computed on the latest schedule version, that schedule is still
 * publishable, and now < lockAt (strict). After lockAt its probabilities are never returned.
 */
export function checkRestitution(input: {
  readonly predictionScheduleVersionId: string;
  readonly predictionLockAt: Instant;
  readonly latestScheduleVersionId: string;
  readonly latestSchedule: ScheduleForPublication;
  readonly now: Instant;
  readonly lockBeforeKickoffMinutes: number;
}): Result<{ readonly lockAt: Instant }, RestitutionRejection> {
  if (input.predictionScheduleVersionId !== input.latestScheduleVersionId) {
    return err('SUPERSEDED');
  }
  if (!(input.now < input.predictionLockAt)) return err('EXPIRED');
  const admissible = checkPublicationAdmissibility(
    input.latestSchedule,
    input.now,
    input.lockBeforeKickoffMinutes,
  );
  if (!admissible.ok) {
    return err(admissible.error === 'LOCKED' ? 'EXPIRED' : 'WITHDRAWN');
  }
  return ok({ lockAt: admissible.value.lockAt });
}
