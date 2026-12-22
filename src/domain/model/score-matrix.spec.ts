import { scorePrediction, summarize } from './metrics';
import {
  extractMarkets,
  MAX_RATE,
  poissonScoreMatrix,
  RESIDUAL_MASS_LIMIT,
  truncatedPoisson,
} from './score-matrix';

describe('truncatedPoisson', () => {
  it.each([0.05, 0.5, 1, 1.37, 2.8, 5, 9])(
    'keeps K >= 2 and residual tail below 1e-10 for lambda=%f',
    (lambda) => {
      const r = truncatedPoisson(lambda);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.pmf.length - 1).toBeGreaterThanOrEqual(2);
      expect(r.value.tail).toBeLessThan(RESIDUAL_MASS_LIMIT);
      // Minimal K: dropping the last cell must break the bound (unless K = 2 is the floor).
      if (r.value.pmf.length - 1 > 2) {
        const withoutLast = r.value.tail + r.value.pmf[r.value.pmf.length - 1];
        expect(withoutLast).toBeGreaterThanOrEqual(RESIDUAL_MASS_LIMIT);
      }
    },
  );

  it.each([0, -1, NaN, Infinity, MAX_RATE + 1])('rejects rate %p', (lambda) => {
    expect(truncatedPoisson(lambda)).toEqual({
      ok: false,
      error: 'INVALID_RATE',
    });
  });
});

describe('poissonScoreMatrix and extractMarkets', () => {
  it.each([
    [1.5, 1.1],
    [0.2, 3.4],
    [4.5, 0.3],
    [0.05, 0.05],
  ])('is non-negative, sums to one, lost mass < 2e-10 (%f, %f)', (lh, la) => {
    const r = poissonScoreMatrix(lh, la);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    let total = 0;
    for (const v of r.value.cells) {
      expect(v).toBeGreaterThanOrEqual(0);
      total += v;
    }
    expect(Math.abs(total - 1)).toBeLessThan(1e-14);
    expect(r.value.lostMass).toBeLessThan(2 * RESIDUAL_MASS_LIMIT);
    const m = extractMarkets(r.value);
    expect(Math.abs(m.homeWin + m.draw + m.awayWin - 1)).toBeLessThan(1e-15);
    expect(Math.abs(m.over25 + m.under25 - 1)).toBeLessThan(1e-15);
    expect(Math.abs(m.bttsYes + m.bttsNo - 1)).toBeLessThan(1e-15);
  });

  it('matches closed forms for lambda_H = lambda_A = 1', () => {
    const r = poissonScoreMatrix(1, 1);
    if (!r.ok) throw new Error(r.error);
    const m = extractMarkets(r.value);
    // Total goals ~ Poisson(2): P(total <= 2) = 5 e^-2.
    expect(m.under25).toBeCloseTo(5 * Math.exp(-2), 9);
    expect(m.bttsYes).toBeCloseTo((1 - Math.exp(-1)) ** 2, 9);
    // Symmetry: home and away wins are equal.
    expect(m.homeWin).toBeCloseTo(m.awayWin, 14);
    // P(draw) = e^-2 * I0(2) = 0.308508322553671...
    expect(m.draw).toBeCloseTo(0.308508322553671, 9);
  });

  it('is deterministic', () => {
    const a = poissonScoreMatrix(1.73, 0.91);
    const b = poissonScoreMatrix(1.73, 0.91);
    expect(a).toEqual(b);
  });
});

describe('metrics', () => {
  const p = {
    homeWin: 0.5,
    draw: 0.3,
    awayWin: 0.2,
    over25: 0.6,
    under25: 0.4,
    bttsYes: 0.55,
    bttsNo: 0.45,
  };

  it('scores a 2-1 home win', () => {
    const s = scorePrediction(p, 2, 1);
    expect(s.matchResult.logLoss).toBeCloseTo(-Math.log(0.5), 14);
    expect(s.matchResult.brier).toBeCloseTo(0.25 + 0.09 + 0.04, 14);
    expect(s.overUnder25.logLoss).toBeCloseTo(-Math.log(0.6), 14);
    expect(s.overUnder25.brier).toBeCloseTo(0.16, 14);
    expect(s.btts.logLoss).toBeCloseTo(-Math.log(0.55), 14);
    expect(s.btts.brier).toBeCloseTo(0.2025, 14);
  });

  it('scores a 0-0 draw', () => {
    const s = scorePrediction(p, 0, 0);
    expect(s.matchResult.logLoss).toBeCloseTo(-Math.log(0.3), 14);
    expect(s.overUnder25.logLoss).toBeCloseTo(-Math.log(0.4), 14);
    expect(s.btts.logLoss).toBeCloseTo(-Math.log(0.45), 14);
  });

  it('summarizes to null when empty, never to zero', () => {
    expect(summarize([])).toEqual({ count: 0, logLoss: null, brier: null });
    expect(
      summarize([
        { logLoss: 1, brier: 0.2 },
        { logLoss: 0.5, brier: 0.4 },
      ]),
    ).toEqual({ count: 2, logLoss: 0.75, brier: 0.30000000000000004 });
  });
});
