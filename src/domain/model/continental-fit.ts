import { err, ok, Result } from '../shared/result';
import { expand, HelmertBasis, helmertBasis } from './helmert';
import { cholesky, choleskySolve, dot, maxAbs } from './linear-algebra';
import {
  DEFAULT_SOLVER_SETTINGS,
  FitError,
  SolverSettings,
} from './poisson-fit';

/**
 * Continental layer (spec 4.4). Club strengths are fixed offsets taken from their national fit
 * before each match; only the competition level mu, the home advantage gamma and the league
 * levels are estimated here:
 *   ln lambda_H = mu + gamma * (neutral ? 0 : 1) + offset_H + O[L_H] + D[L_A]
 *   ln lambda_A = mu + offset_A + O[L_A] + D[L_H]
 * SYMMETRIC: O = S / 2, D = -S / 2, which is the +d/2, -d/2 form with d = S[L_H] - S[L_A].
 * SEPARATE: O and D are free and separately centred.
 * League terms cancel within one league. S, O and D sum to zero (Helmert coordinates) and carry
 * an L2 penalty; mu and gamma never do. kappa = Infinity drops the league terms.
 */
export const CONTINENTAL_FIT_VERSION = 'continental-poisson-newton-v1';

export type LeagueEffects = 'SYMMETRIC' | 'SEPARATE';

export interface ContinentalFixture {
  /** Indices into the league list. */
  readonly homeLeague: number;
  readonly awayLeague: number;
  readonly isNeutralVenue: boolean;
  /** National strengths: attack of the scoring club + defence of the conceding club. */
  readonly homeOffset: number;
  readonly awayOffset: number;
}

export interface ContinentalMatch extends ContinentalFixture {
  readonly homeGoals: number;
  readonly awayGoals: number;
  readonly weight: number;
}

export interface ContinentalProblem {
  readonly leagueCount: number;
  readonly matches: readonly ContinentalMatch[];
  /** Penalty on ||S||^2, > 0; Infinity means no league effect. */
  readonly kappa: number;
  readonly effects: LeagueEffects;
}

export interface ContinentalFit {
  readonly mu: number;
  readonly gamma: number;
  /** Per league: O and D above. */
  readonly attackShift: Float64Array;
  readonly defenceShift: Float64Array;
  readonly iterations: number;
}

interface Layout {
  readonly basis: HelmertBasis;
  readonly blocks: 0 | 1 | 2;
  readonly p: number;
  /** Penalty weight on each league coordinate. */
  readonly penalty: number;
}

function layoutOf(problem: ContinentalProblem): Layout {
  const basis = helmertBasis(problem.leagueCount);
  const blocks =
    problem.kappa === Infinity ? 0 : problem.effects === 'SYMMETRIC' ? 1 : 2;
  return {
    basis,
    blocks,
    p: 2 + blocks * basis.columns,
    // With O = S/2 and D = -S/2, 2 kappa (|O|^2 + |D|^2) = kappa |S|^2: the forms are nested.
    penalty:
      blocks === 0 ? 0 : blocks === 1 ? problem.kappa : 2 * problem.kappa,
  };
}

/** Design rows of the two scoring rates. */
function rows(layout: Layout, m: ContinentalFixture): [number[], number[]] {
  const { basis, blocks, p } = layout;
  const c = basis.columns;
  const home = new Array<number>(p).fill(0);
  const away = new Array<number>(p).fill(0);
  home[0] = 1;
  away[0] = 1;
  home[1] = m.isNeutralVenue ? 0 : 1;
  if (blocks > 0 && m.homeLeague !== m.awayLeague) {
    for (let k = 0; k < c; k += 1) {
      const h = basis.q[m.homeLeague * c + k];
      const a = basis.q[m.awayLeague * c + k];
      if (blocks === 1) {
        home[2 + k] = (h - a) / 2;
        away[2 + k] = (a - h) / 2;
      } else {
        home[2 + k] = h;
        home[2 + c + k] = a;
        away[2 + k] = a;
        away[2 + c + k] = h;
      }
    }
  }
  return [home, away];
}

interface Evaluation {
  readonly objective: number;
  readonly gradient: Float64Array;
  readonly hessian: Float64Array;
}

function evaluate(
  layout: Layout,
  problem: ContinentalProblem,
  weightSum: number,
  theta: Float64Array,
): Evaluation | null {
  const { p, penalty } = layout;
  const gradient = new Float64Array(p);
  const hessian = new Float64Array(p * p);
  let loss = 0;
  for (const m of problem.matches) {
    const [homeRow, awayRow] = rows(layout, m);
    for (const [row, offset, goals] of [
      [homeRow, m.homeOffset, m.homeGoals],
      [awayRow, m.awayOffset, m.awayGoals],
    ] as const) {
      let eta = offset;
      for (let i = 0; i < p; i += 1) eta += row[i] * theta[i];
      const rate = Math.exp(eta);
      if (!(rate > 0) || !Number.isFinite(rate)) return null;
      const w = m.weight / weightSum;
      loss += w * (rate - goals * eta);
      for (let i = 0; i < p; i += 1) {
        if (row[i] === 0) continue;
        gradient[i] += w * (rate - goals) * row[i];
        for (let j = 0; j < p; j += 1)
          hessian[i * p + j] += w * rate * row[i] * row[j];
      }
    }
  }
  for (let i = 2; i < p; i += 1) {
    loss += penalty * theta[i] * theta[i];
    gradient[i] += 2 * penalty * theta[i];
    hessian[i * p + i] += 2 * penalty;
  }
  return Number.isFinite(loss) ? { objective: loss, gradient, hessian } : null;
}

const totalWeight = (problem: ContinentalProblem): number =>
  problem.matches.reduce((s, m) => s + m.weight, 0);

/** Number of free coordinates and objective at a point (exposed for derivative tests). */
export function continentalObjective(
  problem: ContinentalProblem,
  theta?: ArrayLike<number>,
): { readonly size: number; readonly at: Evaluation | null } {
  const layout = layoutOf(problem);
  return {
    size: layout.p,
    at: theta
      ? evaluate(
          layout,
          problem,
          totalWeight(problem),
          Float64Array.from(theta),
        )
      : null,
  };
}

function isValid(problem: ContinentalProblem): boolean {
  const league = (i: number) =>
    Number.isInteger(i) && i >= 0 && i < problem.leagueCount;
  const goals = (g: number) => Number.isInteger(g) && g >= 0;
  return (
    problem.leagueCount >= 2 &&
    problem.kappa > 0 &&
    problem.matches.every(
      (m) =>
        league(m.homeLeague) &&
        league(m.awayLeague) &&
        goals(m.homeGoals) &&
        goals(m.awayGoals) &&
        Number.isFinite(m.homeOffset) &&
        Number.isFinite(m.awayOffset) &&
        m.weight > 0 &&
        Number.isFinite(m.weight),
    )
  );
}

export function fitContinental(
  problem: ContinentalProblem,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS,
): Result<ContinentalFit, FitError> {
  if (!isValid(problem)) return err('INVALID_INPUT');
  if (problem.matches.length <= 1) return err('INSUFFICIENT_MATCHES');
  const layout = layoutOf(problem);
  const { p, basis, blocks } = layout;
  const weightSum = totalWeight(problem);
  let home = 0;
  let away = 0;
  for (const m of problem.matches) {
    home += m.weight * m.homeGoals;
    away += m.weight * m.awayGoals;
  }
  if (!(home > 0) || !(away > 0)) return err('NO_GOALS');
  let theta: Float64Array = new Float64Array(p);
  theta[0] = Math.log(away / weightSum);
  theta[1] = Math.log(home / away);
  let current = evaluate(layout, problem, weightSum, theta);
  if (!current) return err('NON_FINITE');
  let iterations = 0;
  while (maxAbs(current.gradient) > settings.gradientTolerance) {
    if (iterations >= settings.maxIterations) return err('NOT_CONVERGED');
    iterations += 1;
    const factor = cholesky({ n: p, data: current.hessian });
    if (!factor) return err('RANK_DEFICIENT');
    const step = choleskySolve(factor, p, current.gradient).map((v) => -v);
    const slope = dot(current.gradient, step);
    let next: { theta: Float64Array; value: Evaluation } | null = null;
    for (let b = 0, t = 1; b <= settings.maxBacktracks; b += 1, t /= 2) {
      const candidate = theta.map((v, i) => v + t * step[i]);
      const value = evaluate(layout, problem, weightSum, candidate);
      // Below rounding error the Armijo test is meaningless: accept a gradient-reducing step.
      const nearOptimum = t === 1 && -slope < settings.newtonDecrementRoundoff;
      if (
        value &&
        (value.objective <= current.objective + settings.armijo * t * slope ||
          (nearOptimum && maxAbs(value.gradient) < maxAbs(current.gradient)))
      ) {
        next = { theta: candidate, value };
        break;
      }
    }
    if (!next) return err('NOT_CONVERGED');
    theta = next.theta;
    current = next.value;
  }
  const block = (i: number) =>
    expand(
      basis,
      theta.subarray(2 + i * basis.columns, 2 + (i + 1) * basis.columns),
    );
  const zero = new Float64Array(problem.leagueCount);
  const attackShift =
    blocks === 0 ? zero : blocks === 1 ? block(0).map((s) => s / 2) : block(0);
  const defenceShift =
    blocks === 0 ? zero : blocks === 1 ? block(0).map((s) => -s / 2) : block(1);
  return ok({
    mu: theta[0],
    gamma: theta[1],
    attackShift,
    defenceShift,
    iterations,
  });
}

/** Expected 90-minute goals of a fixture. */
export function continentalRates(
  fit: ContinentalFit,
  m: ContinentalFixture,
): { readonly home: number; readonly away: number } {
  const cross = m.homeLeague === m.awayLeague ? 0 : 1;
  return {
    home: Math.exp(
      fit.mu +
        (m.isNeutralVenue ? 0 : fit.gamma) +
        m.homeOffset +
        cross *
          (fit.attackShift[m.homeLeague] + fit.defenceShift[m.awayLeague]),
    ),
    away: Math.exp(
      fit.mu +
        m.awayOffset +
        cross *
          (fit.attackShift[m.awayLeague] + fit.defenceShift[m.homeLeague]),
    ),
  };
}
