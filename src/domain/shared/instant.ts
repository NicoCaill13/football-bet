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

/** A calendar date in the proleptic Gregorian calendar (month 1-12). */
export interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Civil date and wall-clock time, without any time zone. */
export interface CivilDateTime extends CivilDate {
  readonly hour: number;
  readonly minute: number;
  readonly second?: number;
  readonly millisecond?: number;
}

export function isValidCivilDate(date: CivilDate): boolean {
  return (
    Number.isInteger(date.year) &&
    Number.isInteger(date.month) &&
    Number.isInteger(date.day) &&
    date.month >= 1 &&
    date.month <= 12 &&
    date.day >= 1 &&
    date.day <= daysInMonth(date.year, date.month)
  );
}

/**
 * Interprets civil fields as UTC. Every field is range-checked: an impossible value is rejected,
 * never rolled over to another day or hour.
 */
export function instantFromUtcFields(
  fields: CivilDateTime,
): Result<Instant, 'INVALID_INSTANT'> {
  const second = fields.second ?? 0;
  const millisecond = fields.millisecond ?? 0;
  const clockFields = [fields.hour, fields.minute, second, millisecond];
  if (
    !isValidCivilDate(fields) ||
    !clockFields.every(Number.isInteger) ||
    fields.hour < 0 ||
    fields.hour > 23 ||
    fields.minute < 0 ||
    fields.minute > 59 ||
    second < 0 ||
    second > 59 ||
    millisecond < 0 ||
    millisecond > 999
  ) {
    return err('INVALID_INSTANT');
  }
  return ok(
    (daysFromCivil(fields.year, fields.month, fields.day) * MS_PER_DAY +
      ((fields.hour * 60 + fields.minute) * 60 + second) * 1000 +
      millisecond) as Instant,
  );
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
  const offsetSign = m[9] === '-' ? -1 : 1;
  const offsetHours = m[8] ? 0 : Number(m[10]);
  const offsetMinutes = m[8] ? 0 : Number(m[11]);
  if (offsetHours > 23 || offsetMinutes > 59) {
    return err('INVALID_INSTANT');
  }
  const local = instantFromUtcFields({
    year,
    month,
    day,
    hour,
    minute,
    second: m[6] === undefined ? 0 : Number(m[6]),
    millisecond: m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0')),
  });
  if (!local.ok) {
    return local;
  }
  const offsetMs =
    offsetSign * (offsetHours * 60 + offsetMinutes) * MS_PER_MINUTE;
  return ok((local.value - offsetMs) as Instant);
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
