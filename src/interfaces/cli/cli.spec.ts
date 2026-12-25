import { positiveInteger, utcDate } from './cli';

describe('positiveInteger', () => {
  it('reads the option, or its default when absent', () => {
    expect(positiveInteger('--draws', '4', 300)).toBe(4);
    expect(positiveInteger('--draws', undefined, 300)).toBe(300);
  });

  it.each(['abc', '', '0', '-1', '1.5', 'Infinity'])(
    'refuses "%s"',
    (value) => {
      expect(() => positiveInteger('--draws', value, 300)).toThrow(
        `--draws expects a positive integer, got "${value}".`,
      );
    },
  );
});

describe('utcDate', () => {
  it('reads midnight UTC, or null when absent', () => {
    expect(utcDate('--from', '2026-12-26')).toBe(Date.UTC(2026, 11, 26));
    expect(utcDate('--from', undefined)).toBeNull();
  });

  it.each(['', '2026-02-30', '26/12/2026', '2026-12-26T10:00:00Z'])(
    'refuses "%s"',
    (value) => {
      expect(() => utcDate('--from', value)).toThrow(
        `--from expects a date YYYY-MM-DD, got "${value}".`,
      );
    },
  );
});
