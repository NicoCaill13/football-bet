import { err, ok, Result } from '../shared/result';

/**
 * Margin removal on a complete market of one operator and one phase (spec 9, point 1).
 * Reference method: multiplicative, q_i = (1/C_i) / sum_j (1/C_j). Alternatives compared to it
 * (Stage 2): additive, Power and Shin. Market series (Bet365, Pinnacle, averages) are never mixed
 * or substituted: a missing or invalid market yields no reference, and an invalid distribution
 * produced by a method is rejected for that method only.
 */
export type MarginError =
  | 'INCOMPLETE_MARKET'
  | 'INVALID_ODDS'
  | 'NEGATIVE_MARGIN'
  | 'INVALID_DISTRIBUTION';

export const MARGIN_METHODS = [
  'MULTIPLICATIVE',
  'ADDITIVE',
  'POWER',
  'SHIN',
] as const;
export type MarginMethod = (typeof MARGIN_METHODS)[number];

export const MARGIN_REMOVAL_VERSION = 'margin-removal-v2';

export interface MarketReference {
  readonly probabilities: readonly number[];
  readonly overround: number;
  /** Method parameter: POWER exponent k, SHIN insider share z; null otherwise. */
  readonly parameter: number | null;
}

/** Fixed-iteration bisection: deterministic, interval width below 2^-80 of the start. */
const BISECTION_STEPS = 80;

function inverseOdds(
  odds: readonly (number | undefined)[],
  expectedOutcomes: number,
): Result<{ inverse: number[]; overround: number }, MarginError> {
  if (odds.length !== expectedOutcomes || odds.some((o) => o === undefined)) {
    return err('INCOMPLETE_MARKET');
  }
  const values = odds as readonly number[];
  if (values.some((o) => !(o > 1) || !Number.isFinite(o)))
    return err('INVALID_ODDS');
  const inverse = values.map((o) => 1 / o);
  const overround = inverse.reduce((s, v) => s + v, 0);
  // A sum below one is an arbitrage-like inconsistency in a single series: rejected, not used.
  if (overround < 1) return err('NEGATIVE_MARGIN');
  return ok({ inverse, overround });
}

/** Root of a decreasing function on [lo, hi] with f(lo) >= 0 >= f(hi). */
function bisectDecreasing(
  f: (x: number) => number,
  lo: number,
  hi: number,
): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < BISECTION_STEPS; i++) {
    const mid = (a + b) / 2;
    if (f(mid) > 0) a = mid;
    else b = mid;
  }
  return (a + b) / 2;
}

function finish(
  raw: readonly number[],
  overround: number,
  parameter: number | null,
): Result<MarketReference, MarginError> {
  if (raw.some((p) => !Number.isFinite(p) || !(p > 0))) {
    return err('INVALID_DISTRIBUTION');
  }
  const sum = raw.reduce((s, v) => s + v, 0);
  const probabilities = raw.map((p) => p / sum);
  if (probabilities.some((p) => !(p < 1))) return err('INVALID_DISTRIBUTION');
  return ok({ probabilities, overround, parameter });
}

/** q_i = pi_i^k with k >= 1 such that sum_i q_i = 1. */
function power(inverse: readonly number[], overround: number) {
  const g = (k: number) => inverse.reduce((s, p) => s + p ** k, 0) - 1;
  let hi = 2;
  while (g(hi) > 0 && hi < 1024) hi *= 2;
  if (g(hi) > 0) return err('INVALID_DISTRIBUTION' as const);
  const k = overround === 1 ? 1 : bisectDecreasing(g, 1, hi);
  return finish(
    inverse.map((p) => p ** k),
    overround,
    k,
  );
}

/**
 * Shin (1993), as in Strumbelj (2014): q_i(z) = (sqrt(z^2 + 4 (1 - z) pi_i^2 / O) - z) /
 * (2 (1 - z)), z in [0, 1) such that sum_i q_i = 1. Equivalently pi_i^2 / O = z q_i + (1 - z)
 * q_i^2. sum q(0) = sqrt(O) >= 1 and sum q(1-) = sum pi_i^2 / O < 1, so the root exists.
 */
export function shinProbabilities(
  inverse: readonly number[],
  overround: number,
  z: number,
): number[] {
  return inverse.map(
    (p) =>
      (Math.sqrt(z * z + (4 * (1 - z) * p * p) / overround) - z) /
      (2 * (1 - z)),
  );
}

function shin(inverse: readonly number[], overround: number) {
  const h = (z: number) =>
    shinProbabilities(inverse, overround, z).reduce((s, v) => s + v, 0) - 1;
  const z = overround === 1 ? 0 : bisectDecreasing(h, 0, 1 - 1e-12);
  return finish(shinProbabilities(inverse, overround, z), overround, z);
}

export function removeMargin(
  method: MarginMethod,
  odds: readonly (number | undefined)[],
  expectedOutcomes: number,
): Result<MarketReference, MarginError> {
  const base = inverseOdds(odds, expectedOutcomes);
  if (!base.ok) return base;
  const { inverse, overround } = base.value;
  switch (method) {
    case 'MULTIPLICATIVE':
      return finish(
        inverse.map((v) => v / overround),
        overround,
        null,
      );
    case 'ADDITIVE': {
      // q_i = pi_i - (O - 1) / n: a longshot can become non-positive, then rejected.
      const share = (overround - 1) / inverse.length;
      return finish(
        inverse.map((v) => v - share),
        overround,
        null,
      );
    }
    case 'POWER':
      return power(inverse, overround);
    case 'SHIN':
      return shin(inverse, overround);
  }
}

/** Reference method (Stage 1 behaviour, unchanged). */
export function removeMarginMultiplicative(
  odds: readonly (number | undefined)[],
  expectedOutcomes: number,
): Result<MarketReference, MarginError> {
  return removeMargin('MULTIPLICATIVE', odds, expectedOutcomes);
}
