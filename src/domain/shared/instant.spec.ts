import {
  addMinutes,
  instantFromEpochMs,
  instantFromUtcFields,
  isValidCivilDate,
  isMidnightUtc,
  parseInstant,
  toIso,
} from './instant';

describe('Instant', () => {
  it('parses an ISO string with an explicit UTC designator', () => {
    const parsed = parseInstant('2025-03-01T15:00:00Z');
    expect(parsed.ok && toIso(parsed.value)).toBe('2025-03-01T15:00:00.000Z');
  });

  it('normalizes numeric offsets to the same instant', () => {
    const a = parseInstant('2025-03-01T16:00:00+01:00');
    const b = parseInstant('2025-03-01T15:00:00Z');
    expect(a.ok && b.ok && a.value === b.value).toBe(true);
  });

  it('rejects a local time without zone', () => {
    expect(parseInstant('2025-03-01T15:00:00')).toEqual({
      ok: false,
      error: 'MISSING_TIME_ZONE',
    });
    expect(parseInstant('2025-03-01')).toEqual({
      ok: false,
      error: 'MISSING_TIME_ZONE',
    });
  });

  it('rejects an impossible date', () => {
    expect(parseInstant('2025-13-45T15:00:00Z')).toEqual({
      ok: false,
      error: 'INVALID_INSTANT',
    });
  });

  it.each([
    '2025-02-30T15:00:00Z',
    '2025-02-29T15:00:00Z',
    '2100-02-29T15:00:00Z',
    '2025-04-31T15:00:00Z',
    '2025-00-10T15:00:00Z',
    '2025-03-00T15:00:00Z',
    '2025-03-01T24:00:00Z',
    '2025-03-01T15:60:00Z',
    '2025-03-01T15:00:60Z',
    '2025-03-01T15:00:00+24:00',
    '2025-03-01T15:00:00+01:60',
  ])('rejects the impossible calendar or clock value %s', (iso) => {
    expect(parseInstant(iso)).toEqual({ ok: false, error: 'INVALID_INSTANT' });
  });

  it.each([
    ['2024-02-29T15:00:00Z', '2024-02-29T15:00:00.000Z'],
    ['2000-02-29T00:00:00Z', '2000-02-29T00:00:00.000Z'],
    ['2025-12-31T23:59:59.999Z', '2025-12-31T23:59:59.999Z'],
    ['2025-03-01T15:00Z', '2025-03-01T15:00:00.000Z'],
    ['2025-03-01T15:00:00.5Z', '2025-03-01T15:00:00.500Z'],
    ['2025-03-01T00:30:00+01:00', '2025-02-28T23:30:00.000Z'],
    ['2025-03-01T23:30:00-05:30', '2025-03-02T05:00:00.000Z'],
    ['1969-12-31T23:59:59Z', '1969-12-31T23:59:59.000Z'],
  ])('parses the valid edge case %s', (iso, expected) => {
    const parsed = parseInstant(iso);
    expect(parsed.ok && toIso(parsed.value)).toBe(expected);
  });

  it('agrees with Date.UTC on every day of a leap and a common year', () => {
    for (const year of [2023, 2024]) {
      for (let month = 1; month <= 12; month += 1) {
        for (let day = 1; day <= 31; day += 1) {
          const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:34:56Z`;
          const expected = Date.UTC(year, month - 1, day, 12, 34, 56);
          const rollsOver = new Date(expected).getUTCDate() !== day;
          const parsed = parseInstant(iso);
          expect(parsed).toEqual(
            rollsOver
              ? { ok: false, error: 'INVALID_INSTANT' }
              : { ok: true, value: expected },
          );
        }
      }
    }
  });

  it('adds and subtracts minutes exactly', () => {
    const t = instantFromEpochMs(Date.UTC(2025, 2, 1, 15, 0, 0));
    expect(toIso(addMinutes(t, -5))).toBe('2025-03-01T14:55:00.000Z');
    expect(toIso(addMinutes(t, 150))).toBe('2025-03-01T17:30:00.000Z');
  });

  it('detects midnight UTC', () => {
    expect(isMidnightUtc(instantFromEpochMs(Date.UTC(2025, 2, 1)))).toBe(true);
    expect(
      isMidnightUtc(instantFromEpochMs(Date.UTC(2025, 2, 1, 0, 0, 1))),
    ).toBe(false);
  });

  it('refuses a non-integer epoch value', () => {
    expect(() => instantFromEpochMs(1.5)).toThrow(RangeError);
  });
});

describe('civil date helpers', () => {
  it('validates civil dates including leap years', () => {
    expect(isValidCivilDate({ year: 2024, month: 2, day: 29 })).toBe(true);
    expect(isValidCivilDate({ year: 2025, month: 2, day: 29 })).toBe(false);
    expect(isValidCivilDate({ year: 2025, month: 13, day: 1 })).toBe(false);
    expect(isValidCivilDate({ year: 2025, month: 1, day: 1.5 })).toBe(false);
  });

  it('builds a UTC instant from fields and rejects impossible ones', () => {
    const r = instantFromUtcFields({
      year: 2019,
      month: 8,
      day: 9,
      hour: 18,
      minute: 45,
    });
    expect(r.ok && toIso(r.value)).toBe('2019-08-09T18:45:00.000Z');
    expect(
      instantFromUtcFields({
        year: 2025,
        month: 2,
        day: 30,
        hour: 0,
        minute: 0,
      }),
    ).toEqual({ ok: false, error: 'INVALID_INSTANT' });
    expect(
      instantFromUtcFields({
        year: 2025,
        month: 2,
        day: 1,
        hour: 0,
        minute: 0,
        millisecond: 1000,
      }),
    ).toEqual({ ok: false, error: 'INVALID_INSTANT' });
  });
});
