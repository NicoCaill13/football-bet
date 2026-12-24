import { err, ok, Result } from '../shared/result';

/**
 * Linear opinion pool (spec 9, point 3): P = sum_i w_i P_i with w_i >= 0, sum_i w_i = 1, weights
 * minimizing the mean Log-Loss of the observed outcomes. The objective is convex in w (minus log
 * of a linear form), so projected gradient descent with Armijo backtracking converges to the
 * global minimum. Deterministic: fixed start (uniform), fixed settings, no randomness.
 */
export const SIMPLEX_WEIGHTS_VERSION = 'simplex-weights-pgd-v1';

export interface PoolObservation {
  /** probabilities[model][outcome]; every model gives a valid distribution on the same outcomes. */
  readonly probabilities: readonly (readonly number[])[];
  readonly outcome: number;
}

export interface SimplexSettings {
  readonly maxIterations: number;
  /** Stop when max |w_{t+1} - w_t| falls below this value. */
  readonly tolerance: number;
  readonly maxBacktracks: number;
}

export const DEFAULT_SIMPLEX_SETTINGS: SimplexSettings = Object.freeze({
  maxIterations: 2000,
  tolerance: 1e-10,
  maxBacktracks: 100,
});

export type SimplexError =
  'NO_OBSERVATIONS' | 'INVALID_INPUT' | 'NOT_CONVERGED';

export interface SimplexFit {
  readonly weights: readonly number[];
  readonly meanLogLoss: number;
  readonly iterations: number;
}

/** Euclidean projection onto the probability simplex (sort-based, exact). */
export function projectToSimplex(v: readonly number[]): number[] {
  const u = [...v].sort((a, b) => b - a);
  let cumulative = 0;
  let theta = 0;
  for (let i = 0; i < u.length; i++) {
    cumulative += u[i];
    const t = (cumulative - 1) / (i + 1);
    if (u[i] - t > 0) theta = t;
  }
  return v.map((x) => Math.max(0, x - theta));
}

export function mixProbabilities(
  probabilities: readonly (readonly number[])[],
  weights: readonly number[],
): number[] {
  const out = new Array<number>(probabilities[0].length).fill(0);
  for (let m = 0; m < probabilities.length; m++)
    for (let k = 0; k < out.length; k++)
      out[k] += weights[m] * probabilities[m][k];
  return out;
}

function objective(
  data: readonly PoolObservation[],
  w: readonly number[],
): { value: number; gradient: number[] } {
  const g = new Array<number>(w.length).fill(0);
  let value = 0;
  for (const o of data) {
    let p = 0;
    for (let m = 0; m < w.length; m++)
      p += w[m] * o.probabilities[m][o.outcome];
    value -= Math.log(p);
    for (let m = 0; m < w.length; m++)
      g[m] -= o.probabilities[m][o.outcome] / p;
  }
  return {
    value: value / data.length,
    gradient: g.map((x) => x / data.length),
  };
}

export function fitSimplexWeights(
  data: readonly PoolObservation[],
  settings: SimplexSettings = DEFAULT_SIMPLEX_SETTINGS,
): Result<SimplexFit, SimplexError> {
  if (data.length === 0) return err('NO_OBSERVATIONS');
  const models = data[0].probabilities.length;
  for (const o of data) {
    if (o.probabilities.length !== models) return err('INVALID_INPUT');
    if (
      o.probabilities.some(
        (p) => !(p[o.outcome] > 0) || !p.every(Number.isFinite),
      )
    )
      return err('INVALID_INPUT');
  }
  let w = new Array<number>(models).fill(1 / models);
  let current = objective(data, w);
  let step = 1;
  for (let it = 1; it <= settings.maxIterations; it++) {
    let accepted = false;
    let next = w;
    let nextObj = current;
    for (let b = 0; b <= settings.maxBacktracks; b++) {
      next = projectToSimplex(w.map((x, m) => x - step * current.gradient[m]));
      // A vertex with zero probability on an observed outcome is never accepted.
      if (
        data.some(
          (o) => !(mixProbabilities(o.probabilities, next)[o.outcome] > 0),
        )
      ) {
        step /= 2;
        continue;
      }
      nextObj = objective(data, next);
      const decrease = current.gradient.reduce(
        (s, gm, m) => s + gm * (w[m] - next[m]),
        0,
      );
      if (nextObj.value <= current.value - 1e-4 * decrease) {
        accepted = true;
        break;
      }
      step /= 2;
    }
    // Near-collinear members (Poisson vs Dixon-Coles) make the optimum flat: the weights may then
    // be non-unique, but the loss is at its minimum once a step no longer lowers it beyond
    // round-off.
    const gain = accepted ? current.value - nextObj.value : 0;
    const moved = accepted
      ? Math.max(...next.map((x, m) => Math.abs(x - w[m])))
      : 0;
    if (accepted) {
      w = next;
      current = nextObj;
      // Nearly identical members leave a very flat direction: let the step grow (no cap at 1).
      step = Math.min(1e12, step * 2);
    }
    if (!accepted || moved < settings.tolerance || gain < 1e-15) {
      return ok({ weights: w, meanLogLoss: current.value, iterations: it });
    }
  }
  return err('NOT_CONVERGED');
}
