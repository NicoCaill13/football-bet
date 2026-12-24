import {
  MARGIN_METHODS,
  MarginMethod,
  removeMargin,
  removeMarginMultiplicative,
  shinProbabilities,
} from './margin-removal';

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

describe('removeMargin: alternative methods', () => {
  const odds = [1.5, 4.2, 6.5];
  const pi = odds.map((o) => 1 / o);
  const O = pi.reduce((a, b) => a + b, 0);
  const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
  const get = (method: MarginMethod, o: readonly number[] = odds) => {
    const r = removeMargin(method, o, o.length);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

  it('every method returns a distribution on the simplex', () => {
    for (const m of MARGIN_METHODS) {
      const q = get(m).probabilities;
      expect(sum(q)).toBeCloseTo(1, 14);
      q.forEach((p) => expect(p > 0 && p < 1).toBe(true));
    }
  });

  it('additive subtracts the same share from every outcome', () => {
    const q = get('ADDITIVE').probabilities;
    q.forEach((p, i) => expect(p).toBeCloseTo(pi[i] - (O - 1) / 3, 14));
  });

  it('power solves sum pi_i^k = 1 with k > 1', () => {
    const r = get('POWER');
    expect(r.parameter!).toBeGreaterThan(1);
    expect(sum(pi.map((p) => p ** r.parameter!))).toBeCloseTo(1, 12);
    r.probabilities.forEach((p, i) =>
      expect(p).toBeCloseTo(pi[i] ** r.parameter!, 12),
    );
  });

  it('shin satisfies pi_i^2 / O = z q_i + (1 - z) q_i^2 with z in (0, 1)', () => {
    const r = get('SHIN');
    const z = r.parameter!;
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(1);
    r.probabilities.forEach((q, i) =>
      expect(z * q + (1 - z) * q * q).toBeCloseTo((pi[i] * pi[i]) / O, 12),
    );
    expect(sum(shinProbabilities(pi, O, z))).toBeCloseTo(1, 12);
  });

  it('power and shin move probability from the longshot to the favourite', () => {
    const mult = get('MULTIPLICATIVE').probabilities;
    for (const m of ['POWER', 'SHIN'] as const) {
      const q = get(m).probabilities;
      expect(q[0]).toBeGreaterThan(mult[0]);
      expect(q[2]).toBeLessThan(mult[2]);
    }
  });

  it('all methods coincide on a margin-free market', () => {
    const fair = [2, 4, 4];
    for (const m of MARGIN_METHODS) {
      get(m, fair).probabilities.forEach((p, i) =>
        expect(p).toBeCloseTo(1 / fair[i], 14),
      );
    }
    expect(get('POWER', fair).parameter).toBe(1);
    expect(get('SHIN', fair).parameter).toBe(0);
  });

  it('rejects an additive distribution with a non-positive longshot, for that method only', () => {
    const extreme = [1.08, 7, 51];
    expect(removeMargin('ADDITIVE', extreme, 3)).toEqual({
      ok: false,
      error: 'INVALID_DISTRIBUTION',
    });
    expect(removeMargin('SHIN', extreme, 3).ok).toBe(true);
    expect(removeMargin('POWER', extreme, 3).ok).toBe(true);
  });

  it('shares the input validation of the reference method', () => {
    for (const m of MARGIN_METHODS) {
      expect(removeMargin(m, [2.1, undefined, 3.6], 3)).toEqual({
        ok: false,
        error: 'INCOMPLETE_MARKET',
      });
      expect(removeMargin(m, [2.2, 2.2], 2)).toEqual({
        ok: false,
        error: 'NEGATIVE_MARGIN',
      });
    }
  });

  it('is deterministic', () => {
    for (const m of MARGIN_METHODS) {
      expect(get(m).probabilities).toEqual(get(m).probabilities);
    }
  });
});
