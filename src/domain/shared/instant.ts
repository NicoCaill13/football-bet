import { err, ok, Result } from './result';

declare const instantBrand: unique symbol;

/** A UTC instant, as epoch milliseconds. Never derived from the system clock in the domain. */
export type Instant = number & { readonly [instantBrand]: 'Instant' };

export const MS_PER_MINUTE = 60_000;
export const MS_PER_DAY = 86_400_000;

// Date and time with an explicit UTC designator or numeric offset; local times are rejected.
const ISO_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:(Z)|([+-])(\d{2}):(\d{2}))$/;

export type InstantParseError = 'MISSING_TIME_ZONE' | 'INVALID_INSTANT';

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][month - 1];
}

/** Days since 1970-01-01 for a proleptic Gregorian date (H. Hinnant's days_from_civil). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/**
 * Strict ISO-8601 parser. Every calendar and clock field is range-checked, so an impossible date
 * such as 2025-02-30 is rejected instead of being rolled over to another day. Does not rely on
 * Date.parse, whose leniency differs between engines.
 */
export function parseInstant(iso: string): Result<Instant, InstantParseError> {
  const m = ISO_WITH_ZONE.exec(iso);
  if (!m) {
    return err('MISSING_TIME_ZONE');
  }
  const [year, month, day, hour, minute] = [m[1], m[2], m[3], m[4], m[5]].map(
    Number,
  );
  const second = m[6] === undefined ? 0 : Number(m[6]);
  const millis = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0'));
  const offsetSign = m[9] === '-' ? -1 : 1;
  const offsetHours = m[8] ? 0 : Number(m[10]);
  const offsetMinutes = m[8] ? 0 : Number(m[11]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHours > 23 ||
    offsetMinutes > 59
  ) {
    return err('INVALID_INSTANT');
  }
  const localMs =
    daysFromCivil(year, month, day) * MS_PER_DAY +
    ((hour * 60 + minute) * 60 + second) * 1000 +
    millis;
  const offsetMs =
    offsetSign * (offsetHours * 60 + offsetMinutes) * MS_PER_MINUTE;
  return ok((localMs - offsetMs) as Instant);
}

/** Wraps epoch milliseconds coming from a trusted boundary (e.g. a persisted timestamptz). */
export function instantFromEpochMs(ms: number): Instant {
  if (!Number.isSafeInteger(ms)) {
    throw new RangeError('Instant must be an integer number of milliseconds.');
  }
  return ms as Instant;
}

export function addMinutes(instant: Instant, minutes: number): Instant {
  return instantFromEpochMs(instant + minutes * MS_PER_MINUTE);
}

export function isMidnightUtc(instant: Instant): boolean {
  return ((instant % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY === 0;
}

export function toIso(instant: Instant): string {
  return new Date(instant).toISOString();
}
