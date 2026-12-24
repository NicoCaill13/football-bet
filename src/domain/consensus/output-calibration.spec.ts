import {
  applyCalibration,
  fitOutputCalibration,
  IDENTITY_CALIBRATION,
} from './output-calibration';
import { expectedCalibrationError, reliabilityCurve } from './reliability';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/** Overconfident forecaster: reported p = truth sharpened with exponent 2 (temperature 0.5). */
function overconfident(n: number) {
  const r = rng(7);
  return Array.from({ length: n }, () => {
    const h = 0.25 + 0.4 * r();
    const truth = [h, 0.27, 1 - h - 0.27];
    const u = r();
    const outcome = u < truth[0] ? 0 : u < truth[0] + truth[1] ? 1 : 2;
    const sharp = truth.map((p) => p * p);
    const s = sharp.reduce((a, b) => a + b, 0);
    return { probabilities: sharp.map((p) => p / s), outcome };
  });
}

describe('output calibration (multinomial Platt)', () => {
  it('identity parameters leave the distribution unchanged', () => {
    const p = [0.5, 0.3, 0.2];
    applyCalibration(p, IDENTITY_CALIBRATION(3)).forEach((q, k) =>
      expect(q).toBeCloseTo(p[k], 15),
    );
  });

  it('recovers the temperature of an overconfident forecaster (a close to 1/2)', () => {
    const d = overconfident(20000);
    const r = fitOutputCalibration(d);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.parameters[0]).toBeGreaterThan(0.4);
    expect(r.value.parameters[0]).toBeLessThan(0.6);
    const before = expectedCalibrationError(reliabilityCurve(d))!;
    const after = expectedCalibrationError(
      reliabilityCurve(
        d.map((o) => ({
          probabilities: applyCalibration(o.probabilities, r.value.parameters),
          outcome: o.outcome,
        })),
      ),
    )!;
    expect(after).toBeLessThan(before);
  });

  it('works for binary markets and returns distributions on the simplex', () => {
    const d = overconfident(3000).map((o) => ({
      probabilities: [o.probabilities[0], 1 - o.probabilities[0]],
      outcome: o.outcome === 0 ? 0 : 1,
    }));
    const r = fitOutputCalibration(d);
    if (!r.ok) throw new Error(r.error);
    const q = applyCalibration([0.7, 0.3], r.value.parameters);
    expect(q[0] + q[1]).toBeCloseTo(1, 15);
  });

  it('converges when the optimum is reached below the round-off of the mean loss', () => {
    // Frozen regression (H-24h BTTS of the Stage 2 comparison, synthetic reproduction): with v1
    // the Newton decrement stalled near 9e-16 (above 1e-16, below the evaluation noise of a
    // mean of 5 218 log terms) while the line search kept accepting equal losses: NOT_CONVERGED.
    const r = rng(375);
    const data = Array.from({ length: 5218 }, () => {
      const p = 0.35 + 0.3 * r();
      const yes = r() < 0.5 + 0.7 * (p - 0.5) - 0.02;
      return { probabilities: [p, 1 - p], outcome: yes ? 0 : 1 };
    });
    const fit = fitOutputCalibration(data);
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.value.iterations).toBeLessThanOrEqual(5);
    // Order-independent optimum: the reversed sample gives the same parameters.
    const reversed = fitOutputCalibration([...data].reverse());
    expect(reversed.ok).toBe(true);
    if (!reversed.ok) return;
    fit.value.parameters.forEach((x, j) =>
      expect(x).toBeCloseTo(reversed.value.parameters[j], 5),
    );
    // No neighbour improves the loss beyond round-off.
    const loss = (theta: readonly number[]) =>
      data.reduce(
        (sum, o) =>
          sum - Math.log(applyCalibration(o.probabilities, theta)[o.outcome]),
        0,
      ) / data.length;
    for (const [da, db] of [
      [1e-3, 0],
      [-1e-3, 0],
      [0, 1e-3],
      [0, -1e-3],
    ]) {
      const [a0, b0] = fit.value.parameters;
      expect(loss([a0 + da, b0 + db])).toBeGreaterThan(fit.value.meanLogLoss);
    }
  });

  it('rejects invalid input', () => {
    expect(fitOutputCalibration([])).toEqual({
      ok: false,
      error: 'NO_OBSERVATIONS',
    });
    expect(
      fitOutputCalibration([{ probabilities: [0, 1], outcome: 1 }]),
    ).toEqual({
      ok: false,
      error: 'INVALID_INPUT',
    });
  });
});

describe('reliabilityCurve', () => {
  it('bins one-vs-rest and counts every outcome probability', () => {
    const curve = reliabilityCurve([
      { probabilities: [0.65, 0.35], outcome: 0 },
      { probabilities: [0.62, 0.38], outcome: 1 },
    ]);
    expect(curve[6]).toMatchObject({ count: 2, observedFrequency: 0.5 });
    expect(curve[3]).toMatchObject({ count: 2, observedFrequency: 0.5 });
    expect(curve.reduce((s, b) => s + b.count, 0)).toBe(4);
  });
});
