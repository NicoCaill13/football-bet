import { Instant, instantFromEpochMs, toIso } from '../shared/instant';
import {
  checkPublicationAdmissibility,
  computeLockAt,
  ScheduleForPublication,
} from './lock';

const at = (h: number, m: number, s = 0, ms = 0): Instant =>
  instantFromEpochMs(Date.UTC(2025, 2, 1, h, m, s, ms));

const schedule = (
  overrides: Partial<ScheduleForPublication> = {},
): ScheduleForPublication => ({
  scheduledKickoffAt: at(16, 0),
  kickoffPrecision: 'EXACT_TIME',
  status: 'SCHEDULED',
  isConfirmed: true,
  ...overrides,
});

describe('computeLockAt', () => {
  it('is kickoff minus 5 minutes by default', () => {
    const lock = computeLockAt(schedule());
    expect(lock.ok && toIso(lock.value)).toBe('2025-03-01T15:55:00.000Z');
  });

  it('honours a configured non-negative offset, including zero', () => {
    const zero = computeLockAt(schedule(), 0);
    expect(zero.ok && zero.value).toBe(at(16, 0));
    const ten = computeLockAt(schedule(), 10);
    expect(ten.ok && ten.value).toBe(at(15, 50));
  });

  it('rejects a negative or fractional offset', () => {
    expect(computeLockAt(schedule(), -1)).toEqual({
      ok: false,
      error: 'INVALID_LOCK_OFFSET',
    });
    expect(computeLockAt(schedule(), 2.5)).toEqual({
      ok: false,
      error: 'INVALID_LOCK_OFFSET',
    });
  });

  it('never derives a lock from a date-only kickoff', () => {
    expect(computeLockAt(schedule({ kickoffPrecision: 'DATE_ONLY' }))).toEqual({
      ok: false,
      error: 'DATE_ONLY_KICKOFF',
    });
  });
});

describe('checkPublicationAdmissibility', () => {
  it('admits strictly before lockAt', () => {
    const verdict = checkPublicationAdmissibility(
      schedule(),
      at(15, 54, 59, 999),
    );
    expect(verdict.ok && verdict.value.lockAt).toBe(at(15, 55));
  });

  it('rejects exactly at lockAt', () => {
    expect(checkPublicationAdmissibility(schedule(), at(15, 55))).toEqual({
      ok: false,
      error: 'LOCKED',
    });
  });

  it('rejects after lockAt and after kickoff', () => {
    expect(checkPublicationAdmissibility(schedule(), at(15, 55, 0, 1))).toEqual(
      { ok: false, error: 'LOCKED' },
    );
    expect(checkPublicationAdmissibility(schedule(), at(16, 30))).toEqual({
      ok: false,
      error: 'LOCKED',
    });
  });

  it('rejects an unconfirmed match even long before the lock', () => {
    expect(
      checkPublicationAdmissibility(
        schedule({ isConfirmed: false }),
        at(10, 0),
      ),
    ).toEqual({ ok: false, error: 'NOT_CONFIRMED' });
  });

  it.each(['POSTPONED', 'SUSPENDED', 'CANCELLED'] as const)(
    'rejects a %s match',
    (status) => {
      expect(
        checkPublicationAdmissibility(schedule({ status }), at(10, 0)),
      ).toEqual({ ok: false, error: 'NOT_SCHEDULED' });
    },
  );

  it('rejects a date-only kickoff', () => {
    expect(
      checkPublicationAdmissibility(
        schedule({ kickoffPrecision: 'DATE_ONLY' }),
        at(10, 0),
      ),
    ).toEqual({ ok: false, error: 'DATE_ONLY_KICKOFF' });
  });

  it('is deterministic for identical inputs', () => {
    const a = checkPublicationAdmissibility(schedule(), at(12, 0));
    const b = checkPublicationAdmissibility(schedule(), at(12, 0));
    expect(a).toEqual(b);
  });
});
