import { err, ok, Result } from '../shared/result';

/**
 * Ordered logit 1X2 calibration of an Elo rating difference d = R_home - R_away, WITHOUT the
 * home advantage: the asymmetric thresholds absorb it, so HFA is not counted twice.
 *   P(away) = s(c1 - b d), P(draw) = s(c2 - b d) - s(c1 - b d), P(home) = 1 - s(c2 - b d).
 *
 * The mean log-likelihood is globally concave in (b, c1, c2). It is maximized by Newton with an
 * analytic Hessian, in standardized coordinates x = d / RATING_SCALE (b_std = b * RATING_SCALE)
 * so that the three gradient components have comparable magnitudes and the tolerance is
 * attainable in double precision. Every fit starts from the same data-driven point: the result
 * depends only on the pairs, never on a previous fit or on the evaluation order.
 */
export const ORDERED_LOGIT_VERSION = 'ordered-logit-newton-v2';

/** Standardization of rating differences (Elo points). */
export const RATING_SCALE = 400;

export type Outcome1x2 = 'HOME' | 'DRAW' | 'AWAY';

export interface CalibrationPair {
  readonly ratingDiff: number;
  readonly outcome: Outcome1x2;
}

export interface OrderedLogit {
  /** Slope per Elo point (original units). */
  readonly beta: number;
  readonly cut1: number;
  readonly cut2: number;
}

export interface OrderedLogitSettings {
  /** Max-abs gradient of the mean log-likelihood in standardized coordinates. */
  readonly gradientTolerance: number;
  readonly maxIterations: number;
  readonly maxBacktracks: number;
  readonly armijo: number;
  /** Newton decrement g'(-H)^-1 g below which a full step is accepted if it reduces |g|. */
  readonly newtonDecrementRoundoff: number;
}

export const DEFAULT_ORDERED_LOGIT_SETTINGS: OrderedLogitSettings =
  Object.freeze({
    gradientTolerance: 1e-8,
    maxIterations: 100,
    maxBacktracks: 60,
    armijo: 1e-4,
    newtonDecrementRoundoff: 1e-12,
  });

export type OrderedLogitError =
  'MISSING_OUTCOME_CLASS' | 'NOT_CONVERGED' | 'NON_FINITE' | 'SINGULAR_HESSIAN';

const sigmoid = (z: number): number =>
  z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));

export function predictOrderedLogit(
  m: OrderedLogit,
  ratingDiff: number,
): { homeWin: number; draw: number; awayWin: number } {
  const eta = m.beta * ratingDiff;
  const f1 = sigmoid(m.cut1 - eta);
  const f2 = sigmoid(m.cut2 - eta);
  return { homeWin: 1 - f2, draw: f2 - f1, awayWin: f1 };
}

type Vec = [number, number, number];
type Mat = [Vec, Vec, Vec];

interface Evaluation {
  readonly value: number;
  /** Order: (b, c1, c2). */
  readonly gradient: Vec;
  readonly hessian: Mat;
}

/**
 * Mean log-likelihood, analytic gradient and Hessian in coordinates (b, c1, c2) for covariate
 * values `x` (already scaled). Returns value -Infinity when cut2 <= cut1.
 *
 * Per observation, with z1 = c1 - b x, z2 = c2 - b x, a_k = dll/dz_k and A_kl = d2ll/dz_k dz_l:
 *   grad = (-x (a1 + a2), a1, a2)
 *   H_c1c1 = A11, H_c2c2 = A22, H_c1c2 = A12,
 *   H_bc1 = -x (A11 + A12), H_bc2 = -x (A12 + A22), H_bb = x^2 (A11 + 2 A12 + A22).
 */
function evaluate(
  x: readonly number[],
  outcomes: readonly Outcome1x2[],
  b: number,
  c1: number,
  c2: number,
): Evaluation {
  const zero: Mat = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  if (!(c2 > c1))
    return { value: -Infinity, gradient: [0, 0, 0], hessian: zero };
  let value = 0;
  let gB = 0;
  let g1 = 0;
  let g2 = 0;
  let h11 = 0;
  let h22 = 0;
  let h12 = 0;
  let hB1 = 0;
  let hB2 = 0;
  let hBB = 0;
  for (let i = 0; i < x.length; i += 1) {
    const xi = x[i];
    const eta = b * xi;
    const F1 = sigmoid(c1 - eta);
    const F2 = sigmoid(c2 - eta);
    const f1 = F1 * (1 - F1);
    const f2 = F2 * (1 - F2);
    let a1 = 0;
    let a2 = 0;
    let A11 = 0;
    let A12 = 0;
    let A22 = 0;
    const o = outcomes[i];
    if (o === 'AWAY') {
      value += Math.log(F1);
      a1 = 1 - F1;
      A11 = -f1;
    } else if (o === 'HOME') {
      value += Math.log(1 - F2);
      a2 = -F2;
      A22 = -f2;
    } else {
      const p = F2 - F1;
      value += Math.log(p);
      a1 = -f1 / p;
      a2 = f2 / p;
      A11 = (-f1 * (1 - 2 * F1)) / p - (f1 * f1) / (p * p);
      A22 = (f2 * (1 - 2 * F2)) / p - (f2 * f2) / (p * p);
      A12 = (f1 * f2) / (p * p);
    }
    gB -= xi * (a1 + a2);
    g1 += a1;
    g2 += a2;
    h11 += A11;
    h22 += A22;
    h12 += A12;
    hB1 -= xi * (A11 + A12);
    hB2 -= xi * (A12 + A22);
    hBB += xi * xi * (A11 + 2 * A12 + A22);
  }
  const n = x.length;
  return {
    value: value / n,
    gradient: [gB / n, g1 / n, g2 / n],
    hessian: [
      [hBB / n, hB1 / n, hB2 / n],
      [hB1 / n, h11 / n, h12 / n],
      [hB2 / n, h12 / n, h22 / n],
    ],
  };
}

/** Mean log-likelihood and gradient in original units (beta, cut1, cut2). */
export function orderedLogitLikelihood(
  pairs: readonly CalibrationPair[],
  m: OrderedLogit,
): { value: number; gradient: Vec } {
  const e = evaluate(
    pairs.map((p) => p.ratingDiff),
    pairs.map((p) => p.outcome),
    m.beta,
    m.cut1,
    m.cut2,
  );
  return { value: e.value, gradient: e.gradient };
}

/** Analytic Hessian in original units (beta, cut1, cut2); exported for derivative tests. */
export function orderedLogitHessian(
  pairs: readonly CalibrationPair[],
  m: OrderedLogit,
): Mat {
  return evaluate(
    pairs.map((p) => p.ratingDiff),
    pairs.map((p) => p.outcome),
    m.beta,
    m.cut1,
    m.cut2,
  ).hessian;
}

/** Cholesky solve of the 3 x 3 symmetric positive definite system A s = g; null if not SPD. */
function solveSpd3(a: Mat, g: Vec): Vec | null {
  const l = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const scale = Math.max(
    Math.abs(a[0][0]),
    Math.abs(a[1][1]),
    Math.abs(a[2][2]),
  );
  for (let j = 0; j < 3; j += 1) {
    let d = a[j][j];
    for (let k = 0; k < j; k += 1) d -= l[j * 3 + k] ** 2;
    if (!(d > scale * 1e-14) || !Number.isFinite(d)) return null;
    const ljj = Math.sqrt(d);
    l[j * 3 + j] = ljj;
    for (let i = j + 1; i < 3; i += 1) {
      let s = a[i][j];
      for (let k = 0; k < j; k += 1) s -= l[i * 3 + k] * l[j * 3 + k];
      l[i * 3 + j] = s / ljj;
    }
  }
  const y = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    let s = g[i];
    for (let k = 0; k < i; k += 1) s -= l[i * 3 + k] * y[k];
    y[i] = s / l[i * 3 + i];
  }
  const s: Vec = [0, 0, 0];
  for (let i = 2; i >= 0; i -= 1) {
    let v = y[i];
    for (let k = i + 1; k < 3; k += 1) v -= l[k * 3 + i] * s[k];
    s[i] = v / l[i * 3 + i];
  }
  return s;
}

const logit = (p: number): number => Math.log(p / (1 - p));
const maxAbs = (v: Vec): number =>
  Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));

export function fitOrderedLogit(
  pairs: readonly CalibrationPair[],
  settings: OrderedLogitSettings = DEFAULT_ORDERED_LOGIT_SETTINGS,
): Result<OrderedLogit, OrderedLogitError> {
  let away = 0;
  let draw = 0;
  for (const p of pairs) {
    if (p.outcome === 'AWAY') away += 1;
    else if (p.outcome === 'DRAW') draw += 1;
  }
  const n = pairs.length;
  if (away === 0 || draw === 0 || away + draw === n)
    return err('MISSING_OUTCOME_CLASS');
  const x = pairs.map((p) => p.ratingDiff / RATING_SCALE);
  const outcomes = pairs.map((p) => p.outcome);
  // Data-driven start: b = 0 and the empirical cumulative frequencies (always finite here).
  let theta: Vec = [0, logit(away / n), logit((away + draw) / n)];
  let cur = evaluate(x, outcomes, theta[0], theta[1], theta[2]);
  if (!Number.isFinite(cur.value)) return err('NON_FINITE');
  let iterations = 0;
  while (maxAbs(cur.gradient) > settings.gradientTolerance) {
    if (iterations >= settings.maxIterations) return err('NOT_CONVERGED');
    iterations += 1;
    const negH = cur.hessian.map((r) => r.map((v) => -v)) as Mat;
    const step = solveSpd3(negH, cur.gradient);
    if (!step) return err('SINGULAR_HESSIAN');
    const slope =
      step[0] * cur.gradient[0] +
      step[1] * cur.gradient[1] +
      step[2] * cur.gradient[2];
    // Near the optimum the increase of the likelihood is below its rounding error, so the
    // Armijo test is meaningless there: a full Newton step is accepted when it reduces |g|.
    const nearOptimum = slope < settings.newtonDecrementRoundoff;
    let t = 1;
    let accepted = false;
    for (let k = 0; k < settings.maxBacktracks; k += 1) {
      const trial: Vec = [
        theta[0] + t * step[0],
        theta[1] + t * step[1],
        theta[2] + t * step[2],
      ];
      const next = evaluate(x, outcomes, trial[0], trial[1], trial[2]);
      if (
        Number.isFinite(next.value) &&
        (next.value >= cur.value + settings.armijo * t * slope ||
          (nearOptimum &&
            t === 1 &&
            maxAbs(next.gradient) < maxAbs(cur.gradient)))
      ) {
        theta = trial;
        cur = next;
        accepted = true;
        break;
      }
      t *= 0.5;
    }
    if (!accepted) return err('NOT_CONVERGED');
    if (!theta.every(Number.isFinite)) return err('NON_FINITE');
  }
  return ok({
    beta: theta[0] / RATING_SCALE,
    cut1: theta[1],
    cut2: theta[2],
  });
}
