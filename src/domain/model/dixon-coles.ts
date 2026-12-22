import { err, ok, Result } from '../shared/result';
import {
  BrentSettings,
  DEFAULT_BRENT_SETTINGS,
  maximizeBounded,
} from './brent';
import { ScoreMatrix } from './score-matrix';

/**
 * Dixon-Coles low-score correction (spec 4.2), two-stage estimation with w = 0: strengths come
 * from the Poisson fit (stage A); rho is then estimated at fixed rates by bounded Brent (stage B).
 * tau only touches (0,0), (0,1), (1,0), (1,1) and preserves both marginals and the total mass,
 * so every market depending only on total goals >= 3 (Over/Under 2.5) is unchanged.
 */
export const RHO_EPSILON = 1e-6;
export const DIXON_COLES_VERSION = 'dixon-coles-two-stage-v1';

export function rhoBounds(
  lambdaHome: number,
  lambdaAway: number,
): { readonly lower: number; readonly upper: number } {
  return {
    lower: Math.max(-1 / lambdaHome, -1 / lambdaAway),
    upper: Math.min(1 / (lambdaHome * lambdaAway), 1),
  };
}

export function tau(
  x: number,
  y: number,
  lambdaHome: number,
  lambdaAway: number,
  rho: number,
): number {
  if (x === 0 && y === 0) return 1 - lambdaHome * lambdaAway * rho;
  if (x === 0 && y === 1) return 1 + lambdaHome * rho;
  if (x === 1 && y === 0) return 1 + lambdaAway * rho;
  if (x === 1 && y === 1) return 1 - rho;
  return 1;
}

export interface RhoTrainingMatch {
  readonly homeGoals: number;
  readonly awayGoals: number;
  readonly lambdaHome: number;
  readonly lambdaAway: number;
  readonly weight: number;
}

export type RhoStatus = 'ESTIMATED' | 'NOT_IDENTIFIABLE' | 'EMPTY_INTERVAL';

export interface RhoEstimate {
  readonly rho: number;
  readonly status: RhoStatus;
  readonly lower: number | null;
  readonly upper: number | null;
  /** True when the optimum lies within 10 x tolerance of an interval edge (traced, spec). */
  readonly atBound: boolean;
  readonly iterations: number;
}

export type RhoError = 'NON_FINITE_RATE' | 'NOT_CONVERGED';

/**
 * Stage B. The admissible interval is the intersection over all positive-weight training
 * matches: [max a_m + eps, min b_m - eps]. Without any informative low score (or with an empty
 * interval) rho = 0 and the non-identifiability is reported, never hidden.
 */
export function estimateRho(
  matches: readonly RhoTrainingMatch[],
  settings: BrentSettings = DEFAULT_BRENT_SETTINGS,
): Result<RhoEstimate, RhoError> {
  let lower = -Infinity;
  let upper = Infinity;
  let informative = false;
  const used: RhoTrainingMatch[] = [];
  for (const m of matches) {
    if (!(m.weight > 0)) continue;
    if (
      !(m.lambdaHome > 0 && Number.isFinite(m.lambdaHome)) ||
      !(m.lambdaAway > 0 && Number.isFinite(m.lambdaAway))
    ) {
      return err('NON_FINITE_RATE');
    }
    const b = rhoBounds(m.lambdaHome, m.lambdaAway);
    lower = Math.max(lower, b.lower);
    upper = Math.min(upper, b.upper);
    if (m.homeGoals <= 1 && m.awayGoals <= 1) {
      informative = true;
      used.push(m);
    }
  }
  const lo = lower + RHO_EPSILON;
  const hi = upper - RHO_EPSILON;
  const base = {
    lower: Number.isFinite(lo) ? lo : null,
    upper: Number.isFinite(hi) ? hi : null,
  };
  if (!informative) {
    return ok({
      rho: 0,
      status: 'NOT_IDENTIFIABLE',
      ...base,
      atBound: false,
      iterations: 0,
    });
  }
  if (!(lo < hi)) {
    return ok({
      rho: 0,
      status: 'EMPTY_INTERVAL',
      ...base,
      atBound: false,
      iterations: 0,
    });
  }
  const objective = (rho: number): number => {
    let s = 0;
    for (const m of used) {
      s +=
        m.weight *
        Math.log(
          tau(m.homeGoals, m.awayGoals, m.lambdaHome, m.lambdaAway, rho),
        );
    }
    return s;
  };
  const r = maximizeBounded(objective, lo, hi, settings);
  if (!r.converged || !Number.isFinite(r.x)) return err('NOT_CONVERGED');
  const edge = 10 * settings.tolerance;
  return ok({
    rho: r.x,
    status: 'ESTIMATED',
    lower: lo,
    upper: hi,
    atBound: r.x - lo <= edge || hi - r.x <= edge,
    iterations: r.iterations,
  });
}

export interface DixonColesMatrix {
  readonly matrix: ScoreMatrix;
  readonly estimatedRho: number;
  readonly effectiveRho: number;
  readonly rhoWasClamped: boolean;
}

export type DixonColesMatrixError = 'NEGATIVE_CELL';

/**
 * Prediction: rho is projected into this match's interval [a + eps, b - eps] BEFORE tau is
 * applied (never a per-cell clip). The Poisson matrix is left untouched.
 */
export function applyDixonColes(
  poisson: ScoreMatrix,
  lambdaHome: number,
  lambdaAway: number,
  estimatedRho: number,
): Result<DixonColesMatrix, DixonColesMatrixError> {
  const b = rhoBounds(lambdaHome, lambdaAway);
  const lo = b.lower + RHO_EPSILON;
  const hi = b.upper - RHO_EPSILON;
  const effectiveRho = Math.min(hi, Math.max(lo, estimatedRho));
  const width = poisson.awayCutoff + 1;
  const cells = Float64Array.from(poisson.cells);
  let total = 0;
  for (let x = 0; x <= Math.min(1, poisson.homeCutoff); x += 1) {
    for (let y = 0; y <= Math.min(1, poisson.awayCutoff); y += 1) {
      cells[x * width + y] *= tau(x, y, lambdaHome, lambdaAway, effectiveRho);
    }
  }
  for (let i = 0; i < cells.length; i += 1) {
    if (!(cells[i] >= 0)) return err('NEGATIVE_CELL');
    total += cells[i];
  }
  for (let i = 0; i < cells.length; i += 1) cells[i] /= total;
  return ok({
    matrix: { ...poisson, cells },
    estimatedRho,
    effectiveRho,
    rhoWasClamped: effectiveRho !== estimatedRho,
  });
}
