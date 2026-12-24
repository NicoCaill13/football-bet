import {
  add,
  ceilOf,
  compare,
  floorOf,
  Fraction,
  fraction,
  fractionOf,
  multiply,
  ONE,
} from '../shared/exact-decimal';
import { err, ok, Result } from '../shared/result';

/**
 * Price threshold (spec 10.4). For one outcome: P = final calibrated probability, Plow = its
 * prudent quantile, e = min_ev. Constraints: C P >= 1 + e and C Plow > 1. On the 0.01 grid:
 * C_min = max(ceil(100 (1 + e) / P), floor(100 / Plow) + 1) / 100, computed exactly.
 */
export type ThresholdError = 'INVALID_PROBABILITY' | 'INVALID_MIN_EV';

function validProbability(p: number): boolean {
  return Number.isFinite(p) && p > 0 && p <= 1;
}

/** Minimum acceptable odds, in hundredths (e.g. 201n for 2.01). */
export function minimumAcceptableOddsCents(
  probability: number,
  prudentProbability: number,
  minEv: number,
): Result<bigint, ThresholdError> {
  if (!validProbability(probability) || !validProbability(prudentProbability)) {
    return err('INVALID_PROBABILITY');
  }
  if (!(Number.isFinite(minEv) && minEv >= 0)) return err('INVALID_MIN_EV');
  const p = fractionOf(probability);
  const pLow = fractionOf(prudentProbability);
  const hundred = fraction(100n, 1n);
  // 100 (1 + e) / P and 100 / Plow as exact fractions.
  const evBound = multiply(
    multiply(hundred, add(ONE, fractionOf(minEv))),
    fraction(p.denominator, p.numerator),
  );
  const prudentBound = multiply(
    hundred,
    fraction(pLow.denominator, pLow.numerator),
  );
  const a = ceilOf(evBound);
  const b = floorOf(prudentBound) + 1n;
  return ok(a > b ? a : b);
}

/** Direct check of both inequalities for an offered price (any grid). */
export function priceAdmissible(
  odds: number,
  probability: number,
  prudentProbability: number,
  minEv: number,
): boolean {
  if (!validProbability(probability) || !validProbability(prudentProbability))
    return false;
  if (!(Number.isFinite(odds) && odds > 1)) return false;
  const c = fractionOf(odds);
  const evOk =
    compare(
      multiply(c, fractionOf(probability)),
      add(ONE, fractionOf(minEv)),
    ) >= 0;
  const prudentOk =
    compare(multiply(c, fractionOf(prudentProbability)), ONE) > 0;
  return evOk && prudentOk;
}

export function centsToFraction(cents: bigint): Fraction {
  return fraction(cents, 100n);
}
