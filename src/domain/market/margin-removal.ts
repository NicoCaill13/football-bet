import { err, ok, Result } from '../shared/result';

/**
 * Multiplicative margin removal (spec 9.1): q_i = (1/C_i) / sum_j (1/C_j), on a complete market
 * of one operator and one phase. Market series (Bet365, Pinnacle, averages) are never mixed or
 * substituted: a missing or invalid market yields no reference.
 */
export type MarginError =
  'INCOMPLETE_MARKET' | 'INVALID_ODDS' | 'NEGATIVE_MARGIN';

export interface MarketReference {
  readonly probabilities: readonly number[];
  readonly overround: number;
}

export function removeMarginMultiplicative(
  odds: readonly (number | undefined)[],
  expectedOutcomes: number,
): Result<MarketReference, MarginError> {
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
  return ok({ probabilities: inverse.map((v) => v / overround), overround });
}
