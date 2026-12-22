import {
  CalibrationPair,
  DEFAULT_ORDERED_LOGIT_SETTINGS,
  fitOrderedLogit,
  OrderedLogit,
  orderedLogitHessian,
  orderedLogitLikelihood,
  Outcome1x2,
  predictOrderedLogit,
} from './ordered-logit';

/** Deterministic LCG (no Math.random in tests that must be reproducible). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/**
 * League-scale synthetic calibration set: realistic Elo differences (|d| up to ~300, mean |d|
 * around 55, heavier tails than uniform) and outcomes drawn from a known ordered logit.
 */
function leagueScalePairs(
  n: number,
  truth: OrderedLogit,
  seed: number,
): CalibrationPair[] {
  const rnd = lcg(seed);
  const out: CalibrationPair[] = [];
  for (let i = 0; i < n; i += 1) {
    // Sum of uniforms (approximately normal, sd ~ 70) clipped to +-300.
    const z = (rnd() + rnd() + rnd() + rnd() - 2) * 120;
    const d = Math.max(-300, Math.min(300, z));
    const p = predictOrderedLogit(truth, d);
    const u = rnd();
    const outcome: Outcome1x2 =
      u < p.awayWin ? 'AWAY' : u < p.awayWin + p.draw ? 'DRAW' : 'HOME';
    out.push({ ratingDiff: d, outcome });
  }
  return out;
}

const TRUTH: OrderedLogit = { beta: 0.0058, cut1: -1.0, cut2: 0.25 };

describe('ordered logit v2 (analytic Hessian, standardized Newton)', () => {
  const pairs = leagueScalePairs(3000, TRUTH, 7);

  it('analytic Hessian matches central differences of the analytic gradient', () => {
    const m: OrderedLogit = { beta: 0.004, cut1: -0.8, cut2: 0.4 };
    const h = orderedLogitHessian(pairs, m);
    const keys = ['beta', 'cut1', 'cut2'] as const;
    const steps = [1e-7, 1e-5, 1e-5];
    keys.forEach((k, j) => {
      const up = orderedLogitLikelihood(pairs, {
        ...m,
        [k]: m[k] + steps[j],
      }).gradient;
      const dn = orderedLogitLikelihood(pairs, {
        ...m,
        [k]: m[k] - steps[j],
      }).gradient;
      for (let i = 0; i < 3; i += 1) {
        const fd = (up[i] - dn[i]) / (2 * steps[j]);
        expect(Math.abs(h[i][j] - fd)).toBeLessThan(
          1e-5 * Math.max(1, Math.abs(fd)),
        );
      }
    });
    // Symmetric and negative definite (global concavity).
    expect(h[0][1]).toBeCloseTo(h[1][0], 12);
    expect(h[0][0]).toBeLessThan(0);
    expect(h[1][1]).toBeLessThan(0);
    expect(h[2][2]).toBeLessThan(0);
  });

  it('converges on every growing league-scale calibration set (300 to 5000 pairs)', () => {
    const big = leagueScalePairs(5000, TRUTH, 11);
    let fits = 0;
    for (let n = 300; n <= 5000; n += 95) {
      const fit = fitOrderedLogit(big.slice(0, n));
      expect(fit.ok).toBe(true);
      if (!fit.ok) return;
      fits += 1;
      // Stationary point in original units (the beta component scales with |d|).
      const g = orderedLogitLikelihood(big.slice(0, n), fit.value).gradient;
      expect(Math.abs(g[1])).toBeLessThan(1e-7);
      expect(Math.abs(g[2])).toBeLessThan(1e-7);
    }
    expect(fits).toBeGreaterThanOrEqual(50);
  });

  it('recovers the generating parameters at league scale', () => {
    const fit = fitOrderedLogit(leagueScalePairs(5000, TRUTH, 13));
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(Math.abs(fit.value.beta - TRUTH.beta)).toBeLessThan(0.0008);
    expect(Math.abs(fit.value.cut1 - TRUTH.cut1)).toBeLessThan(0.1);
    expect(Math.abs(fit.value.cut2 - TRUTH.cut2)).toBeLessThan(0.1);
  });

  it('depends only on the pairs: identical result regardless of input order', () => {
    const a = fitOrderedLogit(pairs);
    const b = fitOrderedLogit([...pairs].reverse());
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.beta).toBeCloseTo(a.value.beta, 12);
    expect(b.value.cut1).toBeCloseTo(a.value.cut1, 9);
    expect(b.value.cut2).toBeCloseTo(a.value.cut2, 9);
  });

  it('is deterministic bit for bit', () => {
    expect(fitOrderedLogit(pairs)).toEqual(fitOrderedLogit(pairs));
  });

  it('rejects instead of returning an unconverged iterate', () => {
    expect(
      fitOrderedLogit(pairs, {
        ...DEFAULT_ORDERED_LOGIT_SETTINGS,
        maxIterations: 1,
      }),
    ).toEqual({ ok: false, error: 'NOT_CONVERGED' });
  });
});
