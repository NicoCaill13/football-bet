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
