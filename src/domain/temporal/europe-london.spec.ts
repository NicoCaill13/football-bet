import { toIso } from '../shared/instant';
import { londonLocalToUtc } from './europe-london';

const utc = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
) => {
  const r = londonLocalToUtc({ year, month, day, hour, minute });
  return r.ok ? toIso(r.value) : r.error;
};

describe('londonLocalToUtc (Europe/London assumption)', () => {
  it('uses UTC+0 in winter and UTC+1 in summer', () => {
    expect(utc(2025, 1, 18, 15, 0)).toBe('2025-01-18T15:00:00.000Z');
    expect(utc(2025, 8, 16, 15, 0)).toBe('2025-08-16T14:00:00.000Z');
  });

  describe('spring change (last Sunday of March, 2025-03-30)', () => {
    it('keeps GMT just before 01:00 local', () => {
      expect(utc(2025, 3, 30, 0, 59)).toBe('2025-03-30T00:59:00.000Z');
    });

    it.each([
      [1, 0],
      [1, 30],
      [1, 59],
    ])('rejects the skipped local time %i:%i', (h, m) => {
      expect(utc(2025, 3, 30, h, m)).toBe('NONEXISTENT_LOCAL_TIME');
    });

    it('switches to BST at 02:00 local', () => {
      expect(utc(2025, 3, 30, 2, 0)).toBe('2025-03-30T01:00:00.000Z');
      expect(utc(2025, 3, 30, 16, 30)).toBe('2025-03-30T15:30:00.000Z');
    });

    it('is still GMT the day before', () => {
      expect(utc(2025, 3, 29, 15, 0)).toBe('2025-03-29T15:00:00.000Z');
    });
  });

  describe('autumn change (last Sunday of October, 2025-10-26)', () => {
    it('keeps BST just before 01:00 local', () => {
      expect(utc(2025, 10, 26, 0, 59)).toBe('2025-10-25T23:59:00.000Z');
    });

    it.each([
      [1, 0],
      [1, 30],
      [1, 59],
    ])('rejects the repeated local time %i:%i as ambiguous', (h, m) => {
      expect(utc(2025, 10, 26, h, m)).toBe('AMBIGUOUS_LOCAL_TIME');
    });

    it('is GMT from 02:00 local', () => {
      expect(utc(2025, 10, 26, 2, 0)).toBe('2025-10-26T02:00:00.000Z');
      expect(utc(2025, 10, 26, 14, 0)).toBe('2025-10-26T14:00:00.000Z');
    });

    it('is still BST the day before', () => {
      expect(utc(2025, 10, 25, 15, 0)).toBe('2025-10-25T14:00:00.000Z');
    });
  });

  it.each([
    // [year, last Sunday of March, last Sunday of October]
    [2014, 30, 26],
    [2019, 31, 27],
    [2020, 29, 25],
    [2026, 29, 25],
  ])('finds both change dates in %i', (year, march, october) => {
    expect(utc(year, 3, march, 1, 30)).toBe('NONEXISTENT_LOCAL_TIME');
    expect(utc(year, 3, march - 7, 1, 30)).not.toBe('NONEXISTENT_LOCAL_TIME');
    expect(utc(year, 10, october, 1, 30)).toBe('AMBIGUOUS_LOCAL_TIME');
    expect(utc(year, 10, october - 7, 1, 30)).not.toBe('AMBIGUOUS_LOCAL_TIME');
  });

  it('rejects invalid local fields and years before the rule', () => {
    expect(utc(2025, 2, 29, 15, 0)).toBe('INVALID_LOCAL_TIME');
    expect(utc(2025, 3, 1, 24, 0)).toBe('INVALID_LOCAL_TIME');
    expect(utc(1990, 6, 1, 15, 0)).toBe('UNSUPPORTED_YEAR');
  });

  it('handles the year boundary in winter', () => {
    expect(utc(2025, 12, 31, 23, 30)).toBe('2025-12-31T23:30:00.000Z');
    expect(utc(2026, 1, 1, 0, 30)).toBe('2026-01-01T00:30:00.000Z');
  });
});
