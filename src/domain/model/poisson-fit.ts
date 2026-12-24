import { err, ok, Result } from '../shared/result';
import { expand, HelmertBasis, helmertBasis, project } from './helmert';
import { cholesky, choleskySolve, dot, maxAbs } from './linear-algebra';

/**
 * Independent Poisson strength model for one league (spec 4.1, 4.3, stage A with w = 0):
 *   ln lambda_H = mu + gamma + alpha_H + beta_A,   ln lambda_A = mu + alpha_A + beta_H,
 * alpha = Q z_alpha, beta = Q z_beta with the orthonormal Helmert basis Q (sum-to-zero).
 *
 * Normalized objective, with S = sum of match weights (each match counted once):
 *   J = (1/S) sum_m w_m (lambda_H - x ln lambda_H + lambda_A - y ln lambda_A)
 *       + nu (||z_alpha - z0_alpha||^2 + ||z_beta - z0_beta||^2)
 * The intercepts mu and gamma are never penalized. Solved by damped Newton with the analytic
 * Hessian (Armijo backtracking); a non-converged or non-finite fit is rejected, never published.
 */
export const POISSON_SOLVER_VERSION = 'poisson-newton-v2';

export interface SolverSettings {
  /** Convergence when the max-abs gradient falls below this value. */
  readonly gradientTolerance: number;
  readonly maxIterations: number;
  readonly maxBacktracks: number;
  readonly armijo: number;
  /** Newton decrement g'H^-1 g below which a full step is accepted if it reduces the gradient. */
  readonly newtonDecrementRoundoff: number;
}

export const DEFAULT_SOLVER_SETTINGS: SolverSettings = Object.freeze({
  gradientTolerance: 1e-8,
  maxIterations: 100,
  maxBacktracks: 60,
  armijo: 1e-4,
  newtonDecrementRoundoff: 1e-10,
});

export interface FitMatch {
  /** Indices into the team list. */
  readonly home: number;
  readonly away: number;
  readonly homeGoals: number;
  readonly awayGoals: number;
  /**
   * Match weight > 0: time decay in (0, 1], multiplied by a temporal-bootstrap block multiplicity
   * (a positive integer) when resampling. Matches of multiplicity 0 are left out by the caller.
   */
  readonly weight: number;
  /**
   * Number of copies the row stands for (temporal-bootstrap multiplicity k, default 1): weight is
   * the total weight k * w of the copies. Only N_eff uses it, counting k copies of weight w.
   */
  readonly copies?: number;
}

export interface FitProblem {
  readonly teamCount: number;
  readonly matches: readonly FitMatch[];
  /** L2 strength penalty nu >= 0 (intercepts excluded). */
  readonly nu: number;
  /** Optional team-space prior b0 (attack, defence); centred before projection. Default 0. */
  readonly priorAttack?: ArrayLike<number>;
  readonly priorDefence?: ArrayLike<number>;
}

export interface PoissonFit {
  readonly mu: number;
  readonly gamma: number;
  readonly attack: Float64Array;
  readonly defence: Float64Array;
  readonly diagnostics: {
    readonly solverVersion: string;
    readonly iterations: number;
    readonly gradientMaxAbs: number;
    readonly objective: number;
    readonly weightSum: number;
    readonly matchCount: number;
    /** Per team: (sum w)^2 / sum w^2 over its weighted match copies; 0 without matches. */
    readonly effectiveMatches: Float64Array;
  };
}

/** Log-linear parameters that determine the rates (a fit, or a blend of fits). */
export type PoissonStrengths = Pick<
  PoissonFit,
  'mu' | 'gamma' | 'attack' | 'defence'
>;

export type FitError =
  | 'TOO_FEW_TEAMS'
  | 'INSUFFICIENT_MATCHES'
  | 'INVALID_INPUT'
  | 'NO_GOALS'
  | 'RANK_DEFICIENT'
  | 'NON_FINITE'
  | 'NOT_CONVERGED';

/** Parameter layout: [mu, gamma, z_alpha (N-1), z_beta (N-1)]. */
interface Layout {
  readonly basis: HelmertBasis;
  readonly n: number;
  readonly c: number;
  readonly p: number;
}

function centred(
  values: ArrayLike<number> | undefined,
  n: number,
): Float64Array {
  const out = new Float64Array(n);
  if (values === undefined) return out;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += values[i];
  mean /= n;
  for (let i = 0; i < n; i += 1) out[i] = values[i] - mean;
  return out;
}

interface Evaluation {
  readonly objective: number;
  readonly gradient: Float64Array;
}

function teamSpace(
  layout: Layout,
  theta: Float64Array,
): { attack: Float64Array; defence: Float64Array } {
  const { basis, c } = layout;
  return {
    attack: expand(basis, theta.subarray(2, 2 + c)),
    defence: expand(basis, theta.subarray(2 + c, 2 + 2 * c)),
  };
}

function evaluate(
  layout: Layout,
  problem: FitProblem,
  weightSum: number,
  z0: Float64Array,
  theta: Float64Array,
  withHessian: boolean,
): (Evaluation & { hessian: Float64Array | null }) | null {
  const { basis, n, c, p } = layout;
  const { attack, defence } = teamSpace(layout, theta);
  const mu = theta[0];
  const gamma = theta[1];
  // Team-space gradient [mu, gamma, attack(n), defence(n)] and sparse Hessian accumulation.
  const tp = 2 + 2 * n;
  const gTeam = new Float64Array(tp);
  const hTeam = withHessian ? new Float64Array(tp * tp) : null;
  let loss = 0;
  const idxA = (i: number) => 2 + i;
  const idxD = (i: number) => 2 + n + i;
  for (const m of problem.matches) {
    const lh = Math.exp(mu + gamma + attack[m.home] + defence[m.away]);
    const la = Math.exp(mu + attack[m.away] + defence[m.home]);
    if (!Number.isFinite(lh) || !Number.isFinite(la) || lh <= 0 || la <= 0) {
      return null;
    }
    loss +=
      m.weight *
      (lh - m.homeGoals * Math.log(lh) + la - m.awayGoals * Math.log(la));
    const rh = m.weight * (lh - m.homeGoals);
    const ra = m.weight * (la - m.awayGoals);
    const homeRow = [0, 1, idxA(m.home), idxD(m.away)];
    const awayRow = [0, idxA(m.away), idxD(m.home)];
    for (const k of homeRow) gTeam[k] += rh;
    for (const k of awayRow) gTeam[k] += ra;
    if (hTeam) {
      const wh = m.weight * lh;
      const wa = m.weight * la;
      for (const a of homeRow) for (const b of homeRow) hTeam[a * tp + b] += wh;
      for (const a of awayRow) for (const b of awayRow) hTeam[a * tp + b] += wa;
    }
  }
  // Transform to Helmert coordinates: theta-space = T^T (team-space), T = diag(1, 1, Q, Q).
  const gradient = new Float64Array(p);
  gradient[0] = gTeam[0] / weightSum;
  gradient[1] = gTeam[1] / weightSum;
  const gz = project(basis, gTeam.subarray(2, 2 + n));
  const gd = project(basis, gTeam.subarray(2 + n, 2 + 2 * n));
  let penalty = 0;
  for (let k = 0; k < c; k += 1) {
    const da = theta[2 + k] - z0[k];
    const dd = theta[2 + c + k] - z0[c + k];
    penalty += da * da + dd * dd;
    gradient[2 + k] = gz[k] / weightSum + 2 * problem.nu * da;
    gradient[2 + c + k] = gd[k] / weightSum + 2 * problem.nu * dd;
  }
  const objective = loss / weightSum + problem.nu * penalty;
  if (!Number.isFinite(objective)) return null;
  let hessian: Float64Array | null = null;
  if (hTeam) {
    // Column map from theta index to team-space combination: T is (tp x p).
    const t = new Float64Array(tp * p);
    t[0 * p + 0] = 1;
    t[1 * p + 1] = 1;
    for (let i = 0; i < n; i += 1) {
      for (let k = 0; k < c; k += 1) {
        const q = basis.q[i * c + k];
        t[(2 + i) * p + (2 + k)] = q;
        t[(2 + n + i) * p + (2 + c + k)] = q;
      }
    }
    // H = T^T hTeam T / S + 2 nu I on z.
    const ht = new Float64Array(tp * p);
    for (let a = 0; a < tp; a += 1) {
      for (let b = 0; b < tp; b += 1) {
        const v = hTeam[a * tp + b];
        if (v === 0) continue;
        for (let j = 0; j < p; j += 1) ht[a * p + j] += v * t[b * p + j];
      }
    }
    hessian = new Float64Array(p * p);
    for (let i = 0; i < p; i += 1) {
      for (let a = 0; a < tp; a += 1) {
        const ta = t[a * p + i];
        if (ta === 0) continue;
        for (let j = 0; j < p; j += 1) hessian[i * p + j] += ta * ht[a * p + j];
      }
    }
    for (let i = 0; i < p * p; i += 1) hessian[i] /= weightSum;
    for (let k = 2; k < p; k += 1) hessian[k * p + k] += 2 * problem.nu;
  }
  return { objective, gradient, hessian };
}

function validate(problem: FitProblem): FitError | null {
  if (!Number.isInteger(problem.teamCount) || problem.teamCount < 2) {
    return 'TOO_FEW_TEAMS';
  }
  if (!(problem.nu >= 0) || !Number.isFinite(problem.nu))
    return 'INVALID_INPUT';
  for (const m of problem.matches) {
    const indexOk = (i: number) =>
      Number.isInteger(i) && i >= 0 && i < problem.teamCount;
    const goalsOk = (g: number) => Number.isInteger(g) && g >= 0;
    if (
      !indexOk(m.home) ||
      !indexOk(m.away) ||
      m.home === m.away ||
      !goalsOk(m.homeGoals) ||
      !goalsOk(m.awayGoals) ||
      !(m.weight > 0 && Number.isFinite(m.weight)) ||
      (m.copies !== undefined && !(Number.isInteger(m.copies) && m.copies >= 1))
    ) {
      return 'INVALID_INPUT';
    }
  }
  // Guard N_L <= 1: a league with at most one weighted match cannot be fitted.
  if (problem.matches.length <= 1) return 'INSUFFICIENT_MATCHES';
  return null;
}

/** Objective and gradient at an arbitrary point (exposed for finite-difference tests). */
export function poissonObjective(
  problem: FitProblem,
  theta: ArrayLike<number>,
): { objective: number; gradient: Float64Array; hessian: Float64Array } | null {
  const layout = makeLayout(problem.teamCount);
  const weightSum = problem.matches.reduce((s, m) => s + m.weight, 0);
  const z0 = priorCoordinates(layout, problem);
  const r = evaluate(
    layout,
    problem,
    weightSum,
    z0,
    Float64Array.from(theta),
    true,
  );
  return r && r.hessian
    ? { objective: r.objective, gradient: r.gradient, hessian: r.hessian }
    : null;
}

function makeLayout(n: number): Layout {
  const basis = helmertBasis(n);
  return { basis, n, c: n - 1, p: 2 + 2 * (n - 1) };
}

function priorCoordinates(layout: Layout, problem: FitProblem): Float64Array {
  const z0 = new Float64Array(2 * layout.c);
  z0.set(project(layout.basis, centred(problem.priorAttack, layout.n)), 0);
  z0.set(
    project(layout.basis, centred(problem.priorDefence, layout.n)),
    layout.c,
  );
  return z0;
}

export function fitPoisson(
  problem: FitProblem,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS,
): Result<PoissonFit, FitError> {
  const invalid = validate(problem);
  if (invalid) return err(invalid);
  const layout = makeLayout(problem.teamCount);
  const { n, p } = layout;
  let weightSum = 0;
  let homeGoals = 0;
  let awayGoals = 0;
  for (const m of problem.matches) {
    weightSum += m.weight;
    homeGoals += m.weight * m.homeGoals;
    awayGoals += m.weight * m.awayGoals;
  }
  if (!(homeGoals > 0) || !(awayGoals > 0)) return err('NO_GOALS');
  const z0 = priorCoordinates(layout, problem);
  // Deterministic start: intercepts at the weighted goal means, strengths at the prior.
  let theta = new Float64Array(p);
  theta[0] = Math.log(awayGoals / weightSum);
  theta[1] = Math.log(homeGoals / awayGoals);
  theta.set(z0, 2);
  let current = evaluate(layout, problem, weightSum, z0, theta, true);
  if (!current) return err('NON_FINITE');
  let iterations = 0;
  while (maxAbs(current.gradient) > settings.gradientTolerance) {
    if (iterations >= settings.maxIterations) return err('NOT_CONVERGED');
    iterations += 1;
    const hessian = current.hessian;
    if (!hessian) return err('NON_FINITE');
    const factor = cholesky({ n: p, data: hessian });
    if (!factor) return err('RANK_DEFICIENT');
    const step = choleskySolve(factor, p, current.gradient);
    for (let i = 0; i < p; i += 1) step[i] = -step[i];
    const slope = dot(current.gradient, step);
    let t = 1;
    let accepted: ReturnType<typeof evaluate> = null;
    let candidate = theta;
    for (let b = 0; b <= settings.maxBacktracks; b += 1) {
      candidate = new Float64Array(p);
      for (let i = 0; i < p; i += 1) candidate[i] = theta[i] + t * step[i];
      const trial = evaluate(layout, problem, weightSum, z0, candidate, true);
      // Near the optimum the decrease of J is below its rounding error, so the Armijo test is
      // meaningless there: a full Newton step is then accepted when it reduces the gradient.
      const nearOptimum = t === 1 && -slope < settings.newtonDecrementRoundoff;
      if (
        trial &&
        (trial.objective <= current.objective + settings.armijo * t * slope ||
          (nearOptimum && maxAbs(trial.gradient) < maxAbs(current.gradient)))
      ) {
        accepted = trial;
        break;
      }
      t /= 2;
    }
    if (!accepted) {
      return err('NOT_CONVERGED');
    }
    theta = candidate;
    current = accepted;
  }
  const { attack, defence } = teamSpace(layout, theta);
  for (const v of [theta[0], theta[1], ...attack, ...defence]) {
    if (!Number.isFinite(v)) return err('NON_FINITE');
  }
  const sw = new Float64Array(n);
  const sw2 = new Float64Array(n);
  for (const m of problem.matches) {
    for (const i of [m.home, m.away]) {
      // k copies of weight w = weight / k: sum w = weight, sum w^2 = weight^2 / k.
      sw[i] += m.weight;
      sw2[i] += (m.weight * m.weight) / (m.copies ?? 1);
    }
  }
  const effectiveMatches = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    effectiveMatches[i] = sw2[i] > 0 ? (sw[i] * sw[i]) / sw2[i] : 0;
  }
  return ok({
    mu: theta[0],
    gamma: theta[1],
    attack,
    defence,
    diagnostics: {
      solverVersion: POISSON_SOLVER_VERSION,
      iterations,
      gradientMaxAbs: maxAbs(current.gradient),
      objective: current.objective,
      weightSum,
      matchCount: problem.matches.length,
      effectiveMatches,
    },
  });
}

/** Expected goals for a fixture under a fit. */
export function expectedGoals(
  fit: PoissonStrengths,
  home: number,
  away: number,
): { readonly home: number; readonly away: number } {
  return {
    home: Math.exp(fit.mu + fit.gamma + fit.attack[home] + fit.defence[away]),
    away: Math.exp(fit.mu + fit.attack[away] + fit.defence[home]),
  };
}
