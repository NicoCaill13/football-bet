import {
  addMinutes,
  instantFromEpochMs,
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
