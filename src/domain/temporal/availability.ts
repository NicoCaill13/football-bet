import {
  addMinutes,
  Instant,
  instantFromEpochMs,
  MS_PER_DAY,
} from '../shared/instant';
import { ResultKind } from '../shared/result-kind';
import { err, ok, Result } from '../shared/result';
import { Kickoff, ScheduleStatus } from './lock';

export type TimestampQuality = 'OBSERVED' | 'PUBLISHED' | 'ESTIMATED';

/**
 * PROSPECTIVE: production and prospective evaluation. Only OBSERVED data, collected by T.
 * ARCHIVE: reconstruction of an archive without contemporaneous collection. OBSERVED, or
 *   PUBLISHED with a reliable publication instant (never the file import date).
 * ESTIMATED_SIMULATION: separate historical simulation. Estimates are admitted and reported.
 */
export type AvailabilityMode =
  'PROSPECTIVE' | 'ARCHIVE' | 'ESTIMATED_SIMULATION';

/** Anything whose use at decision instant T depends on when it became knowable. */
export interface TimedRecord {
  /** First collection of the data by this system. */
  readonly collectedAt: Instant;
  /** Instant from which the data counts as known (for a result: resultAvailableAt). */
  readonly availableAt: Instant;
  readonly availabilityQuality: TimestampQuality;
}

export type ExclusionReason =
  | 'QUALITY_NOT_ADMITTED'
  | 'COLLECTED_AFTER_DECISION'
  | 'AVAILABLE_AFTER_DECISION';

const ADMITTED_QUALITIES: Readonly<
  Record<AvailabilityMode, readonly TimestampQuality[]>
> = {
  PROSPECTIVE: ['OBSERVED'],
  ARCHIVE: ['OBSERVED', 'PUBLISHED'],
  ESTIMATED_SIMULATION: ['OBSERVED', 'PUBLISHED', 'ESTIMATED'],
};

/**
 * Anti-leakage test at decision instant T. The kickoff time is never an input: it is not proof
 * that a score is available.
 * - OBSERVED: collectedAt <= T and availableAt <= T (a future fixture already collected is fine,
 *   because its availableAt is its own collection).
 * - PUBLISHED / ESTIMATED: availableAt <= T only.
 */
export function checkAvailability(
  record: TimedRecord,
  decisionAt: Instant,
  mode: AvailabilityMode,
): Result<true, ExclusionReason> {
  if (!ADMITTED_QUALITIES[mode].includes(record.availabilityQuality)) {
    return err('QUALITY_NOT_ADMITTED');
  }
  if (record.availabilityQuality === 'OBSERVED') {
    if (!(record.collectedAt <= decisionAt)) {
      return err('COLLECTED_AFTER_DECISION');
    }
  }
  if (!(record.availableAt <= decisionAt)) {
    return err('AVAILABLE_AFTER_DECISION');
  }
  return ok(true);
}

export interface AvailabilityFilter<R extends TimedRecord> {
  readonly available: readonly R[];
  readonly excluded: readonly {
    readonly record: R;
    readonly reason: ExclusionReason;
  }[];
  /** Share of admitted records whose availability is ESTIMATED; 0 when none are admitted. */
  readonly estimatedShare: number;
}

/** Splits records into admitted / excluded at T, preserving input order. Pure and deterministic. */
export function filterAvailable<R extends TimedRecord>(
  records: readonly R[],
  decisionAt: Instant,
  mode: AvailabilityMode,
): AvailabilityFilter<R> {
  const available: R[] = [];
  const excluded: { record: R; reason: ExclusionReason }[] = [];
  for (const record of records) {
    const verdict = checkAvailability(record, decisionAt, mode);
    if (verdict.ok) {
      available.push(record);
    } else {
      excluded.push({ record, reason: verdict.error });
    }
  }
  const estimated = available.filter(
    (r) => r.availabilityQuality === 'ESTIMATED',
  ).length;
  return {
    available,
    excluded,
    estimatedShare: available.length === 0 ? 0 : estimated / available.length,
  };
}

export const ESTIMATED_RESULT_DELAY_MINUTES = 150;
export const DATE_ONLY_RESULT_HOUR_UTC = 6;

export type EstimationError = 'RESULT_NOT_REGULATION' | 'SCHEDULE_NOT_PLAYED';

export interface EstimatedAvailability {
  readonly availableAt: Instant;
  readonly availabilityQuality: 'ESTIMATED';
}

/**
 * Historical approximation of when a final score became known, for an ordinary match finished
 * in 90 minutes. kickoff + 150 min when the time is known; next day 06:00 UTC when only the date
 * is known. Always ESTIMATED. Refused for non-regulation outcomes and for postponed, suspended
 * or cancelled schedules. Valid for results only: never for odds or xG.
 */
export function estimateResultAvailableAt(
  kickoff: Kickoff,
  resultKind: ResultKind,
  scheduleStatus: ScheduleStatus,
): Result<EstimatedAvailability, EstimationError> {
  if (resultKind !== 'REGULATION_FINAL') {
    return err('RESULT_NOT_REGULATION');
  }
  if (scheduleStatus !== 'SCHEDULED') {
    return err('SCHEDULE_NOT_PLAYED');
  }
  if (kickoff.kickoffPrecision === 'EXACT_TIME') {
    return ok({
      availableAt: addMinutes(
        kickoff.scheduledKickoffAt,
        ESTIMATED_RESULT_DELAY_MINUTES,
      ),
      availabilityQuality: 'ESTIMATED',
    });
  }
  const startOfDay =
    kickoff.scheduledKickoffAt -
    (((kickoff.scheduledKickoffAt % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY);
  return ok({
    availableAt: instantFromEpochMs(
      startOfDay + MS_PER_DAY + DATE_ONLY_RESULT_HOUR_UTC * 3_600_000,
    ),
    availabilityQuality: 'ESTIMATED',
  });
}

/**
 * Availability of an observed final result: the official instant when one exists, otherwise the
 * first collection of the final result. Kickoff plays no role.
 */
export function resolveObservedResultAvailableAt(input: {
  readonly officialResultAvailableAt: Instant | null;
  readonly firstCollectedAt: Instant;
}): Instant {
  return input.officialResultAvailableAt ?? input.firstCollectedAt;
}
