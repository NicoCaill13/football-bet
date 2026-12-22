import { err, ok, Result } from './result';

declare const instantBrand: unique symbol;

/** A UTC instant, as epoch milliseconds. Never derived from the system clock in the domain. */
export type Instant = number & { readonly [instantBrand]: 'Instant' };

export const MS_PER_MINUTE = 60_000;
export const MS_PER_DAY = 86_400_000;

// Date and time with an explicit UTC designator or numeric offset; local times are rejected.
const ISO_WITH_ZONE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export type InstantParseError = 'MISSING_TIME_ZONE' | 'INVALID_INSTANT';

export function parseInstant(iso: string): Result<Instant, InstantParseError> {
  if (!ISO_WITH_ZONE.test(iso)) {
    return err('MISSING_TIME_ZONE');
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ok(ms as Instant) : err('INVALID_INSTANT');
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
