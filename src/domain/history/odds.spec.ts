import { normalizeDecimalOdds } from './odds';

describe('normalizeDecimalOdds', () => {
  it.each([
    ['1.50', '1.5'],
    ['2', '2'],
    ['2.00', '2'],
    ['01.91', '1.91'],
    [' 3.25 ', '3.25'],
    ['1.0001', '1.0001'],
    ['1000', '1000'],
  ])('normalizes %s to %s', (raw, expected) => {
    expect(normalizeDecimalOdds(raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['1', '1.00', '0.95', '0'])('rejects %s as not above one', (raw) => {
    expect(normalizeDecimalOdds(raw)).toEqual({
      ok: false,
      error: 'ODDS_NOT_ABOVE_ONE',
    });
  });

  it.each(['', 'abc', '1,5', '-2', '1.23456', '1e2', '2.'])(
    'rejects malformed value %p',
    (raw) => {
      expect(normalizeDecimalOdds(raw)).toEqual({
        ok: false,
        error: 'INVALID_ODDS',
      });
    },
  );
});
