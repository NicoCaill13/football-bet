import { removeMarginMultiplicative } from './margin-removal';

describe('removeMarginMultiplicative', () => {
  it('normalizes inverse odds proportionally', () => {
    const r = removeMarginMultiplicative([2.1, 3.4, 3.6], 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const inv = [1 / 2.1, 1 / 3.4, 1 / 3.6];
    const s = inv[0] + inv[1] + inv[2];
    expect(r.value.overround).toBeCloseTo(s, 15);
    r.value.probabilities.forEach((p, i) =>
      expect(p).toBeCloseTo(inv[i] / s, 15),
    );
    expect(r.value.probabilities.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 15);
  });

  it('rejects an incomplete market instead of substituting', () => {
    expect(removeMarginMultiplicative([2.1, undefined, 3.6], 3)).toEqual({
      ok: false,
      error: 'INCOMPLETE_MARKET',
    });
    expect(removeMarginMultiplicative([1.9], 2)).toEqual({
      ok: false,
      error: 'INCOMPLETE_MARKET',
    });
  });

  it('rejects invalid odds and a negative margin', () => {
    expect(removeMarginMultiplicative([1, 3], 2)).toEqual({
      ok: false,
      error: 'INVALID_ODDS',
    });
    expect(removeMarginMultiplicative([2.2, 2.2], 2)).toEqual({
      ok: false,
      error: 'NEGATIVE_MARGIN',
    });
  });
});
