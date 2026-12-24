import { err, ok, Result } from '../shared/result';

/**
 * Multinomial Platt calibration after mixing (spec 9.1): q_k proportional to
 * exp(a ln p_k + b_k), b_0 = 0 (identifiability), a = 1 / temperature. Identity at a = 1, b = 0.
 * Conditional-logit Newton with backtracking on the mean Log-Loss (convex in (a, b)).
 * v2: stopping tolerance at the evaluation precision of the mean loss, strict line-search decrease.
 */
export const OUTPUT_CALIBRATION_VERSION = 'platt-multinomial-newton-v2';

export interface CalibrationObservation {
  readonly probabilities: readonly number[];
  readonly outcome: number;
}

export interface OutputCalibration {
  /** [a, b_1, ..., b_{K-1}]. */
  readonly parameters: readonly number[];
  readonly iterations: number;
  readonly meanLogLoss: number;
}

export type CalibrationError =
  'NO_OBSERVATIONS' | 'INVALID_INPUT' | 'NOT_CONVERGED';

export const IDENTITY_CALIBRATION = (outcomes: number): readonly number[] => [
  1,
  ...new Array<number>(outcomes - 1).fill(0),
];

/** Features z_k of outcome k: [ln p_k, e_k (k >= 1)]. */
function features(p: readonly number[], k: number): number[] {
  const z = new Array<number>(p.length).fill(0);
  z[0] = Math.log(p[k]);
  if (k >= 1) z[k] = 1;
  return z;
}

export function applyCalibration(
  p: readonly number[],
  parameters: readonly number[],
): number[] {
  const u = p.map((_, k) =>
    features(p, k).reduce((s, z, j) => s + z * parameters[j], 0),
  );
  const max = Math.max(...u);
  const e = u.map((x) => Math.exp(x - max));
  const sum = e.reduce((s, x) => s + x, 0);
  return e.map((x) => x / sum);
}

function evaluate(
  data: readonly CalibrationObservation[],
  theta: readonly number[],
): { value: number; gradient: number[]; hessian: number[][] } {
  const d = theta.length;
  const g = new Array<number>(d).fill(0);
  const h = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  let value = 0;
  for (const o of data) {
    const q = applyCalibration(o.probabilities, theta);
    const zs = o.probabilities.map((_, k) => features(o.probabilities, k));
    const mean = new Array<number>(d).fill(0);
    for (let k = 0; k < q.length; k++)
      for (let j = 0; j < d; j++) mean[j] += q[k] * zs[k][j];
    value -= Math.log(q[o.outcome]);
    for (let j = 0; j < d; j++) g[j] += mean[j] - zs[o.outcome][j];
    for (let k = 0; k < q.length; k++)
      for (let i = 0; i < d; i++)
        for (let j = 0; j < d; j++)
          h[i][j] += q[k] * (zs[k][i] - mean[i]) * (zs[k][j] - mean[j]);
  }
  const n = data.length;
  return {
    value: value / n,
    gradient: g.map((x) => x / n),
    hessian: h.map((row) => row.map((x) => x / n)),
  };
}

/** Solves H x = g by Gaussian elimination with partial pivoting; null if singular. */
function solve(h: number[][], g: number[]): number[] | null {
  const n = g.length;
  const a = h.map((row, i) => [...row, g[i]]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(a[r][c]) > Math.abs(a[pivot][c])) pivot = r;
    if (Math.abs(a[pivot][c]) < 1e-14) return null;
    [a[c], a[pivot]] = [a[pivot], a[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let j = c; j <= n; j++) a[r][j] -= f * a[c][j];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

export function fitOutputCalibration(
  data: readonly CalibrationObservation[],
  maxIterations = 50,
): Result<OutputCalibration, CalibrationError> {
  if (data.length === 0) return err('NO_OBSERVATIONS');
  const k = data[0].probabilities.length;
  if (
    k < 2 ||
    data.some(
      (o) =>
        o.probabilities.length !== k ||
        o.probabilities.some((p) => !(p > 0 && p <= 1)),
    )
  )
    return err('INVALID_INPUT');
  let theta = [...IDENTITY_CALIBRATION(k)];
  let cur = evaluate(data, theta);
  for (let it = 1; it <= maxIterations; it++) {
    const dir = solve(cur.hessian, cur.gradient);
    if (!dir) return err('NOT_CONVERGED');
    // Newton decrement g' H^-1 g / 2 = predicted loss improvement. The mean of n log terms is
    // evaluated with a round-off of order sqrt(n) eps |f|: below that, no step can be told
    // apart from noise and the current point is the optimum to working precision.
    const decrement =
      cur.gradient.reduce((sum, gj, j) => sum + gj * dir[j], 0) / 2;
    const tolerance = Math.max(
      1e-16,
      Math.sqrt(data.length) *
        Number.EPSILON *
        Math.max(1, Math.abs(cur.value)),
    );
    if (decrement <= tolerance) {
      return ok({
        parameters: theta,
        iterations: it - 1,
        meanLogLoss: cur.value,
      });
    }
    let t = 1;
    let accepted = false;
    for (let b = 0; b < 40; b++) {
      const next = theta.map((x, j) => x - t * dir[j]);
      const nextEval = evaluate(data, next);
      // Strict decrease: once 1e-4 t g'd falls below one ulp of the loss, the Armijo bound
      // alone would accept an equal value and the solver could stall without progress.
      if (
        nextEval.value < cur.value &&
        nextEval.value <=
          cur.value -
            1e-4 * t * cur.gradient.reduce((s, gj, j) => s + gj * dir[j], 0)
      ) {
        theta = next;
        cur = nextEval;
        accepted = true;
        break;
      }
      t /= 2;
    }
    if (!accepted) {
      // Newton decrement at round-off: the current point is the optimum.
      return ok({ parameters: theta, iterations: it, meanLogLoss: cur.value });
    }
  }
  return err('NOT_CONVERGED');
}
