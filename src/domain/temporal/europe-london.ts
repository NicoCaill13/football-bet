import {
  addMinutes,
  CivilDateTime,
  Instant,
  instantFromUtcFields,
  MS_PER_DAY,
} from '../shared/instant';
import { err, ok, Result } from '../shared/result';

/**
 * Europe/London wall-clock time to UTC, by the EU summer-time rule in force in the UK since 1996:
 * BST (UTC+1) from 01:00 UTC on the last Sunday of March to 01:00 UTC on the last Sunday of
 * October; GMT (UTC+0) otherwise. Pure arithmetic, no time-zone database.
 *
 * A local time skipped by the spring change is NONEXISTENT; a local time repeated by the autumn
 * change is AMBIGUOUS. Both are rejected, never guessed.
 */
export const EUROPE_LONDON_RULE_FIRST_YEAR = 1996;

export type LondonTimeError =
  | 'INVALID_LOCAL_TIME'
  | 'UNSUPPORTED_YEAR'
  | 'NONEXISTENT_LOCAL_TIME'
  | 'AMBIGUOUS_LOCAL_TIME';

function lastSundayAt0100Utc(year: number, month: number): Instant {
  const lastDay = instantFromUtcFields({
    year,
    month,
    day: 31,
    hour: 1,
    minute: 0,
  });
  if (!lastDay.ok) {
    throw new RangeError('March and October always have 31 days.');
  }
  // 1970-01-01 was a Thursday: weekday index 0 = Sunday.
  const dayIndex = Math.floor(lastDay.value / MS_PER_DAY);
  const weekday = (((dayIndex + 4) % 7) + 7) % 7;
  return (lastDay.value - weekday * MS_PER_DAY) as Instant;
}

/** True when the UTC instant falls within British Summer Time of its own year. */
export function isBritishSummerTime(instant: Instant, year: number): boolean {
  return (
    instant >= lastSundayAt0100Utc(year, 3) &&
    instant < lastSundayAt0100Utc(year, 10)
  );
}

export function londonLocalToUtc(
  local: CivilDateTime,
): Result<Instant, LondonTimeError> {
  const asUtc = instantFromUtcFields(local);
  if (!asUtc.ok) {
    return err('INVALID_LOCAL_TIME');
  }
  if (local.year < EUROPE_LONDON_RULE_FIRST_YEAR) {
    return err('UNSUPPORTED_YEAR');
  }
  const ifBst = addMinutes(asUtc.value, -60);
  const ifGmt = asUtc.value;
  const bstFits = isBritishSummerTime(ifBst, local.year);
  const gmtFits = !isBritishSummerTime(ifGmt, local.year);
  if (bstFits && gmtFits) {
    return err('AMBIGUOUS_LOCAL_TIME');
  }
  if (bstFits) {
    return ok(ifBst);
  }
  if (gmtFits) {
    return ok(ifGmt);
  }
  return err('NONEXISTENT_LOCAL_TIME');
}
