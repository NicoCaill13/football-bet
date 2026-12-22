import {
  inferSeasonFromDates,
  resolveFileSeason,
  seasonContaining,
  seasonFromDirectoryName,
  seasonStartYear,
} from './season';

const d = (year: number, month: number, day: number) => ({ year, month, day });

describe('season inference', () => {
  it('uses the earliest date, ignoring a late finish (2019-2020 ended in August)', () => {
    expect(
      inferSeasonFromDates([d(2020, 8, 2), d(2019, 8, 9), d(2020, 3, 8)]),
    ).toEqual({ ok: true, value: '2019-2020' });
  });

  it('rejects a file whose earliest match is not in July-December', () => {
    expect(inferSeasonFromDates([d(2020, 1, 5)])).toEqual({
      ok: false,
      error: 'EARLIEST_MATCH_OUTSIDE_SEASON_START_WINDOW',
    });
    expect(inferSeasonFromDates([])).toEqual({
      ok: false,
      error: 'NO_MATCH_DATE',
    });
  });

  it('reads the provider directory convention', () => {
    expect(seasonFromDirectoryName('1920')).toBe('2019-2020');
    expect(seasonFromDirectoryName('9900')).toBe('2099-2100');
    expect(seasonFromDirectoryName('1921')).toBeNull();
    expect(seasonFromDirectoryName('history')).toBeNull();
  });

  it('cross-checks the directory name when it is meaningful', () => {
    expect(resolveFileSeason([d(2019, 8, 9)], '1920')).toEqual({
      ok: true,
      value: '2019-2020',
    });
    expect(resolveFileSeason([d(2019, 8, 9)], '1819')).toEqual({
      ok: false,
      error: 'DIRECTORY_SEASON_MISMATCH',
    });
    expect(resolveFileSeason([d(2019, 8, 9)], 'downloads')).toEqual({
      ok: true,
      value: '2019-2020',
    });
    expect(resolveFileSeason([d(2019, 8, 9)], null)).toEqual({
      ok: true,
      value: '2019-2020',
    });
  });

  it('maps a date to its July-June season', () => {
    expect(seasonContaining(d(2026, 12, 22))).toBe('2026-2027');
    expect(seasonContaining(d(2027, 5, 30))).toBe('2026-2027');
    expect(seasonContaining(d(2026, 7, 1))).toBe('2026-2027');
  });

  it('validates season labels', () => {
    expect(seasonStartYear('2014-2015')).toBe(2014);
    expect(() => seasonStartYear('2014-2016')).toThrow(RangeError);
  });
});
