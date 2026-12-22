import { err, ok, Result } from '../shared/result';

/**
 * Ordered logit 1X2 calibration of an Elo rating difference d = R_home - R_away, WITHOUT the
 * home advantage: the asymmetric thresholds absorb it, so HFA is not counted twice.
 *   P(away) = s(c1 - b d), P(draw) = s(c2 - b d) - s(c1 - b d), P(home) = 1 - s(c2 - b d).
 * Mean log-likelihood maximized by damped Newton; the Hessian is the central difference of the
 * analytic gradient (3 x 3), symmetrized. Deterministic for a given input order.
 */
export const ORDERED_LOGIT_VERSION = 'ordered-logit-newton-v1';

export type Outcome1x2 = 'HOME' | 'DRAW' | 'AWAY';

export interface CalibrationPair {
  readonly ratingDiff: number;
  readonly outcome: Outcome1x2;
}

export interface OrderedLogit {
  readonly beta: number;
  readonly cut1: number;
  readonly cut2: number;
}

export interface OrderedLogitSettings {
  readonly gradientTolerance: number;
  readonly maxIterations: number;
}

export const DEFAULT_ORDERED_LOGIT_SETTINGS: OrderedLogitSettings =
  Object.freeze({ gradientTolerance: 1e-9, maxIterations: 100 });

export type OrderedLogitError =
  'MISSING_OUTCOME_CLASS' | 'NOT_CONVERGED' | 'NON_FINITE';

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

/** Mean log-likelihood and its gradient in (beta, cut1, cut2); -Infinity when cut2 <= cut1. */
export function orderedLogitLikelihood(
  pairs: readonly CalibrationPair[],
  m: OrderedLogit,
): { value: number; gradient: Vec } {
  if (!(m.cut2 > m.cut1)) return { value: -Infinity, gradient: [0, 0, 0] };
  let value = 0;
  const g: Vec = [0, 0, 0];
  for (const p of pairs) {
    const d = p.ratingDiff;
    const eta = m.beta * d;
    const f1 = sigmoid(m.cut1 - eta);
    const f2 = sigmoid(m.cut2 - eta);
    if (p.outcome === 'AWAY') {
      value += Math.log(f1);
      const s = 1 - f1;
      g[1] += s;
      g[0] -= d * s;
    } else if (p.outcome === 'HOME') {
      value += Math.log(1 - f2);
      g[2] -= f2;
      g[0] += d * f2;
    } else {
      const prob = f2 - f1;
      value += Math.log(prob);
      const a1 = (f1 * (1 - f1)) / prob;
      const a2 = (f2 * (1 - f2)) / prob;
      g[1] -= a1;
      g[2] += a2;
      g[0] += d * (a1 - a2);
    }
  }
  const n = pairs.length;
  return { value: value / n, gradient: [g[0] / n, g[1] / n, g[2] / n] };
}

const logit = (p: number): number => Math.log(p / (1 - p));

function solve3(h: number[][], g: Vec): Vec | null {
  const a = h.map((row, i) => [...row, g[i]]);
  for (let c = 0; c < 3; c += 1) {
    let piv = c;
    for (let r = c + 1; r < 3; r += 1)
      if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
    if (Math.abs(a[piv][c]) < 1e-300) return null;
    [a[c], a[piv]] = [a[piv], a[c]];
    for (let r = 0; r < 3; r += 1) {
      if (r === c) continue;
      const f = a[r][c] / a[c][c];
      for (let k = c; k < 4; k += 1) a[r][k] -= f * a[c][k];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

export function fitOrderedLogit(
  pairs: readonly CalibrationPair[],
  start: OrderedLogit | null = null,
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
  let m: OrderedLogit = start ?? {
    beta: Math.LN10 / 400,
    cut1: logit(away / n),
    cut2: logit((away + draw) / n),
  };
  let cur = orderedLogitLikelihood(pairs, m);
  if (!Number.isFinite(cur.value)) {
    m = { beta: 0, cut1: logit(away / n), cut2: logit((away + draw) / n) };
    cur = orderedLogitLikelihood(pairs, m);
  }
  const scale: Vec = [1e-6, 1e-4, 1e-4];
  for (let iter = 0; iter < settings.maxIterations; iter += 1) {
    if (Math.max(...cur.gradient.map(Math.abs)) <= settings.gradientTolerance)
      return ok(m);
    const keys: (keyof OrderedLogit)[] = ['beta', 'cut1', 'cut2'];
    const h: number[][] = [[], [], []];
    for (let j = 0; j < 3; j += 1) {
      const plus = orderedLogitLikelihood(pairs, {
        ...m,
        [keys[j]]: m[keys[j]] + scale[j],
      });
      const minus = orderedLogitLikelihood(pairs, {
        ...m,
        [keys[j]]: m[keys[j]] - scale[j],
      });
      for (let i = 0; i < 3; i += 1) {
        h[i][j] = (plus.gradient[i] - minus.gradient[i]) / (2 * scale[j]);
      }
    }
    for (let i = 0; i < 3; i += 1) {
      for (let j = i + 1; j < 3; j += 1)
        h[i][j] = h[j][i] = 0.5 * (h[i][j] + h[j][i]);
    }
    // Newton direction for a maximum: solve (-H) step = g; fall back to the gradient.
    let step = solve3(
      h.map((r) => r.map((v) => -v)),
      cur.gradient,
    );
    const slope = step
      ? step[0] * cur.gradient[0] +
        step[1] * cur.gradient[1] +
        step[2] * cur.gradient[2]
      : 0;
    if (!step || !(slope > 0)) step = [...cur.gradient] as Vec;
    let t = 1;
    let accepted = false;
    for (let k = 0; k < 60; k += 1) {
      const trial: OrderedLogit = {
        beta: m.beta + t * step[0],
        cut1: m.cut1 + t * step[1],
        cut2: m.cut2 + t * step[2],
      };
      const next = orderedLogitLikelihood(pairs, trial);
      if (Number.isFinite(next.value) && next.value >= cur.value) {
        m = trial;
        cur = next;
        accepted = true;
        break;
      }
      t *= 0.5;
    }
    if (!accepted) return err('NOT_CONVERGED');
    if (![m.beta, m.cut1, m.cut2].every(Number.isFinite))
      return err('NON_FINITE');
  }
  return Math.max(...cur.gradient.map(Math.abs)) <= settings.gradientTolerance
    ? ok(m)
    : err('NOT_CONVERGED');
}
