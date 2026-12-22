import { maximizeBounded } from './brent';
import {
  applyDixonColes,
  estimateRho,
  RHO_EPSILON,
  rhoBounds,
  RhoTrainingMatch,
  tau,
} from './dixon-coles';
import {
  extractMarkets,
  poissonScoreMatrix,
  ScoreMatrix,
} from './score-matrix';

const matrix = (lh: number, la: number): ScoreMatrix => {
  const m = poissonScoreMatrix(lh, la);
  if (!m.ok) throw new Error(m.error);
  return m.value;
};

function marginals(m: ScoreMatrix): { home: number[]; away: number[] } {
  const w = m.awayCutoff + 1;
  const home = new Array<number>(m.homeCutoff + 1).fill(0);
  const away = new Array<number>(w).fill(0);
  for (let x = 0; x <= m.homeCutoff; x += 1) {
    for (let y = 0; y <= m.awayCutoff; y += 1) {
      home[x] += m.cells[x * w + y];
      away[y] += m.cells[x * w + y];
    }
  }
  return { home, away };
}

describe('maximizeBounded (Brent)', () => {
  it('finds an interior maximum', () => {
    const r = maximizeBounded((x) => -((x - 0.3) ** 2), -1, 1);
    expect(r.converged).toBe(true);
    expect(r.x).toBeCloseTo(0.3, 8);
  });

  it('returns a bound when the function is monotone', () => {
    expect(maximizeBounded((x) => x, -1, 2).x).toBeCloseTo(2, 6);
    expect(maximizeBounded((x) => -x, -1, 2).x).toBeCloseTo(-1, 6);
  });

  it('handles a non-quadratic concave function', () => {
    const r = maximizeBounded((x) => Math.log(x) - x, 0.01, 5);
    expect(r.x).toBeCloseTo(1, 7);
  });
});

describe('Dixon-Coles tau and projection', () => {
  it('rho = 0 is exactly the Poisson matrix', () => {
    const p = matrix(1.4, 1.1);
    const dc = applyDixonColes(p, 1.4, 1.1, 0);
    expect(dc.ok).toBe(true);
    if (!dc.ok) return;
    expect(dc.value.effectiveRho).toBe(0);
    expect(dc.value.rhoWasClamped).toBe(false);
    for (let i = 0; i < p.cells.length; i += 1) {
      expect(dc.value.matrix.cells[i]).toBeCloseTo(p.cells[i], 15);
    }
  });

  it.each([-0.15, -0.05, 0.08])(
    'keeps marginals, total mass and Over 2.5 unchanged at fixed rates (rho=%p)',
    (rho) => {
      const p = matrix(1.6, 0.9);
      const dc = applyDixonColes(p, 1.6, 0.9, rho);
      if (!dc.ok) throw new Error(dc.error);
      const a = marginals(p);
      const b = marginals(dc.value.matrix);
      a.home.forEach((v, i) => expect(b.home[i]).toBeCloseTo(v, 14));
      a.away.forEach((v, i) => expect(b.away[i]).toBeCloseTo(v, 14));
      const mp = extractMarkets(p);
      const md = extractMarkets(dc.value.matrix);
      expect(md.over25).toBeCloseTo(mp.over25, 14);
      expect(md.under25).toBeCloseTo(mp.under25, 14);
      // rho < 0 inflates 0-0 / 1-1 and deflates 1-0 / 0-1 (spec tau): more draws than Poisson.
      if (rho < 0) expect(md.draw).toBeGreaterThan(mp.draw);
    },
  );

  it('projects rho into the match interval before tau and logs the clamp', () => {
    const lh = 3.5;
    const la = 2.5;
    const b = rhoBounds(lh, la);
    const dc = applyDixonColes(matrix(lh, la), lh, la, 0.5);
    if (!dc.ok) throw new Error(dc.error);
    expect(dc.value.estimatedRho).toBe(0.5);
    expect(dc.value.rhoWasClamped).toBe(true);
    expect(dc.value.effectiveRho).toBeCloseTo(b.upper - RHO_EPSILON, 15);
    expect(Math.min(...dc.value.matrix.cells)).toBeGreaterThanOrEqual(0);
  });

  it('tau is non-negative on the projected interval', () => {
    const b = rhoBounds(1.2, 2.2);
    for (const rho of [b.lower + RHO_EPSILON, b.upper - RHO_EPSILON]) {
      for (const [x, y] of [
        [0, 0],
        [0, 1],
        [1, 0],
        [1, 1],
      ]) {
        expect(tau(x, y, 1.2, 2.2, rho)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('estimateRho', () => {
  function sample(rho: number, n: number): RhoTrainingMatch[] {
    // Deterministic expected-count design: weights equal to the DC probabilities of small scores
    // at fixed rates, plus a mass of larger scores. The weighted MLE recovers rho.
    const lh = 1.4;
    const la = 1.1;
    const p = matrix(lh, la);
    const dc = applyDixonColes(p, lh, la, rho);
    if (!dc.ok) throw new Error(dc.error);
    const w = p.awayCutoff + 1;
    const out: RhoTrainingMatch[] = [];
    for (let x = 0; x <= 6; x += 1) {
      for (let y = 0; y <= 6; y += 1) {
        out.push({
          homeGoals: x,
          awayGoals: y,
          lambdaHome: lh,
          lambdaAway: la,
          weight: n * dc.value.matrix.cells[x * w + y],
        });
      }
    }
    return out;
  }

  it('recovers rho from an exact expected-count design', () => {
    const r = estimateRho(sample(-0.12, 1000));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.status).toBe('ESTIMATED');
    expect(r.value.rho).toBeCloseTo(-0.12, 5);
  });

  it('optimizes on the intersection of all positive-weight intervals', () => {
    const data = sample(0, 100);
    data.push({
      homeGoals: 3,
      awayGoals: 3,
      lambdaHome: 4,
      lambdaAway: 3,
      weight: 1,
    });
    const r = estimateRho(data);
    if (!r.ok) throw new Error(r.error);
    const tight = rhoBounds(4, 3);
    expect(r.value.upper).toBeCloseTo(tight.upper - RHO_EPSILON, 15);
    expect(r.value.rho).toBeLessThanOrEqual(r.value.upper!);
  });

  it('returns rho = 0 and flags non-identifiability without informative small scores', () => {
    const r = estimateRho([
      {
        homeGoals: 2,
        awayGoals: 2,
        lambdaHome: 1.3,
        lambdaAway: 1.1,
        weight: 1,
      },
      {
        homeGoals: 3,
        awayGoals: 0,
        lambdaHome: 1.3,
        lambdaAway: 1.1,
        weight: 1,
      },
    ]);
    expect(r).toEqual({
      ok: true,
      value: expect.objectContaining({ rho: 0, status: 'NOT_IDENTIFIABLE' }),
    });
  });

  it('ignores zero-weight matches for the interval', () => {
    const data = sample(0, 100);
    data.push({
      homeGoals: 0,
      awayGoals: 0,
      lambdaHome: 9,
      lambdaAway: 9,
      weight: 0,
    });
    const r = estimateRho(data);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.upper).toBeCloseTo(
      rhoBounds(1.4, 1.1).upper - RHO_EPSILON,
      12,
    );
  });

  it('is deterministic', () => {
    expect(estimateRho(sample(-0.05, 500))).toEqual(
      estimateRho(sample(-0.05, 500)),
    );
  });
});
