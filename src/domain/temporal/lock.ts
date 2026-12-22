import { addMinutes, Instant } from '../shared/instant';
import { err, ok, Result } from '../shared/result';

export const DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES = 5;

export type KickoffPrecision = 'EXACT_TIME' | 'DATE_ONLY';
export type ScheduleStatus =
  'SCHEDULED' | 'POSTPONED' | 'SUSPENDED' | 'CANCELLED';

export interface Kickoff {
  readonly scheduledKickoffAt: Instant;
  readonly kickoffPrecision: KickoffPrecision;
}

export interface ScheduleForPublication extends Kickoff {
  readonly status: ScheduleStatus;
  readonly isConfirmed: boolean;
}

export type LockError = 'DATE_ONLY_KICKOFF' | 'INVALID_LOCK_OFFSET';

/**
 * lockAt = scheduledKickoffAt - lockBeforeKickoffMinutes (UTC). A lock is never derived from a
 * date-only kickoff, whose time of day is unknown.
 */
export function computeLockAt(
  kickoff: Kickoff,
  lockBeforeKickoffMinutes: number = DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES,
): Result<Instant, LockError> {
  if (
    !Number.isInteger(lockBeforeKickoffMinutes) ||
    lockBeforeKickoffMinutes < 0
  ) {
    return err('INVALID_LOCK_OFFSET');
  }
  if (kickoff.kickoffPrecision !== 'EXACT_TIME') {
    return err('DATE_ONLY_KICKOFF');
  }
  return ok(addMinutes(kickoff.scheduledKickoffAt, -lockBeforeKickoffMinutes));
}

export type PublicationRejection =
  LockError | 'NOT_SCHEDULED' | 'NOT_CONFIRMED' | 'LOCKED';

/**
 * Pre-match admissibility: a confirmed, scheduled match with now < lockAt (strict). At or after
 * lockAt the prediction is rejected, even if its computation started in time. Callers must run
 * this check at planning, atomically at publication, and on every read.
 */
export function checkPublicationAdmissibility(
  schedule: ScheduleForPublication,
  now: Instant,
  lockBeforeKickoffMinutes: number = DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES,
): Result<{ readonly lockAt: Instant }, PublicationRejection> {
  const lockAt = computeLockAt(schedule, lockBeforeKickoffMinutes);
  if (!lockAt.ok) {
    return lockAt;
  }
  if (schedule.status !== 'SCHEDULED') {
    return err('NOT_SCHEDULED');
  }
  if (!schedule.isConfirmed) {
    return err('NOT_CONFIRMED');
  }
  if (!(now < lockAt.value)) {
    return err('LOCKED');
  }
  return ok({ lockAt: lockAt.value });
}
