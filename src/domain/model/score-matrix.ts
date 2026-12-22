import { err, ok, Result } from '../shared/result';

/**
 * Score matrix of the independent Poisson model and market extraction (spec 4.1).
 * Each marginal is truncated at the smallest K >= 2 whose residual tail mass is below
 * RESIDUAL_MASS_LIMIT; the lost joint mass is checked, then the matrix is renormalized.
 * The seven outcomes form three markets normalized separately (3 + 2 + 2), 90 minutes only.
 */
export const RESIDUAL_MASS_LIMIT = 1e-10;
export const MIN_GOALS_CUTOFF = 2;
export const MAX_GOALS_CUTOFF = 60;
/** Rates outside (0, MAX_RATE] are rejected rather than silently clipped. */
export const MAX_RATE = 20;

export interface MarketProbabilities {
  readonly homeWin: number;
  readonly draw: number;
  readonly awayWin: number;
  readonly over25: number;
  readonly under25: number;
  readonly bttsYes: number;
  readonly bttsNo: number;
}

export interface ScoreMatrix {
  readonly homeCutoff: number;
  readonly awayCutoff: number;
  /** Row-major (homeCutoff + 1) x (awayCutoff + 1), renormalized to sum to one. */
  readonly cells: Float64Array;
  /** Joint mass outside the truncated grid before renormalization. */
  readonly lostMass: number;
}

export type ScoreMatrixError = 'INVALID_RATE' | 'CUTOFF_EXCEEDED';

/** Truncated Poisson pmf by recurrence p0 = e^-lambda, p(k+1) = p(k) lambda / (k + 1). */
export function truncatedPoisson(
  lambda: number,
): Result<{ pmf: Float64Array; tail: number }, ScoreMatrixError> {
  if (!(lambda > 0 && lambda <= MAX_RATE)) return err('INVALID_RATE');
  const values: number[] = [Math.exp(-lambda)];
  let cumulative = values[0];
  let k = 0;
  while (k < MIN_GOALS_CUTOFF || 1 - cumulative >= RESIDUAL_MASS_LIMIT) {
    if (k >= MAX_GOALS_CUTOFF) return err('CUTOFF_EXCEEDED');
    const next = (values[k] * lambda) / (k + 1);
    values.push(next);
    cumulative += next;
    k += 1;
  }
  return ok({
    pmf: Float64Array.from(values),
    tail: Math.max(0, 1 - cumulative),
  });
}

export function poissonScoreMatrix(
  lambdaHome: number,
  lambdaAway: number,
): Result<ScoreMatrix, ScoreMatrixError> {
  const home = truncatedPoisson(lambdaHome);
  if (!home.ok) return home;
  const away = truncatedPoisson(lambdaAway);
  if (!away.ok) return away;
  const h = home.value.pmf;
  const a = away.value.pmf;
  const cells = new Float64Array(h.length * a.length);
  let total = 0;
  for (let x = 0; x < h.length; x += 1) {
    for (let y = 0; y < a.length; y += 1) {
      const v = h[x] * a[y];
      cells[x * a.length + y] = v;
      total += v;
    }
  }
  const lostMass = Math.max(0, 1 - total);
  // Independent marginals: lost joint mass <= tailH + tailA < 2e-10 (plus rounding).
  if (lostMass > 2 * RESIDUAL_MASS_LIMIT + 1e-14) return err('CUTOFF_EXCEEDED');
  for (let i = 0; i < cells.length; i += 1) cells[i] /= total;
  return ok({
    homeCutoff: h.length - 1,
    awayCutoff: a.length - 1,
    cells,
    lostMass,
  });
}

export function extractMarkets(matrix: ScoreMatrix): MarketProbabilities {
  const width = matrix.awayCutoff + 1;
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over = 0;
  let under = 0;
  let yes = 0;
  let no = 0;
  for (let x = 0; x <= matrix.homeCutoff; x += 1) {
    for (let y = 0; y < width; y += 1) {
      const v = matrix.cells[x * width + y];
      if (x > y) homeWin += v;
      else if (x === y) draw += v;
      else awayWin += v;
      if (x + y >= 3) over += v;
      else under += v;
      if (x >= 1 && y >= 1) yes += v;
      else no += v;
    }
  }
  const oneXTwo = homeWin + draw + awayWin;
  const ou = over + under;
  const btts = yes + no;
  return {
    homeWin: homeWin / oneXTwo,
    draw: draw / oneXTwo,
    awayWin: awayWin / oneXTwo,
    over25: over / ou,
    under25: under / ou,
    bttsYes: yes / btts,
    bttsNo: no / btts,
  };
}
