import { compare, fractionOf, multiply } from '../shared/exact-decimal';
import { minimumAcceptableOddsCents, priceAdmissible } from './price-threshold';

export const FIXED_UNIT_VERSION = 'fixed-unit-v1';

export interface OutcomeCandidate {
  readonly market: 'MATCH_RESULT' | 'OVER_UNDER_2_5';
  readonly outcome: string;
  readonly probability: number;
  /** null when the prudent quantile is undefined (too few bootstrap successes): SKIP. */
  readonly prudentProbability: number | null;
  /** Offered prices by operator (raw, with margin); missing offers simply absent. */
  readonly offers: Readonly<Record<string, number>>;
  readonly won: boolean;
}

export interface Selection {
  readonly market: OutcomeCandidate['market'];
  readonly outcome: string;
  readonly operator: string;
  readonly odds: number;
  readonly minimumAcceptableOdds: number;
  readonly probability: number;
  readonly prudentProbability: number;
  readonly ev: number;
  readonly prudentEv: number;
  /** FIXED_UNIT net result: odds - 1 if won, -1 otherwise. */
  readonly net: number;
}

export type MatchDecision =
  | { readonly kind: 'BET'; readonly selection: Selection }
  | { readonly kind: 'NO_BET' }
  | { readonly kind: 'SKIP'; readonly reason: 'PRUDENT_PROBABILITY_MISSING' };

/**
 * Spec 10.2 / 10.4 for one match: for each outcome, the best available offer is the highest
 * offer at or above the exact floor C_min; it must satisfy C P >= 1 + e and C Plow > 1. Among
 * admissible outcomes keep the highest prudent EV (C Plow - 1), compared exactly: one bet per
 * match at most. A missing prudent quantile on an outcome that has offers means SKIP.
 */
export function decideMatch(
  candidates: readonly OutcomeCandidate[],
  minEv: number,
): MatchDecision {
  let best: Selection | null = null;
  for (const c of candidates) {
    const operators = Object.keys(c.offers).sort();
    if (operators.length === 0) continue;
    if (c.prudentProbability === null)
      return { kind: 'SKIP', reason: 'PRUDENT_PROBABILITY_MISSING' };
    const floor = minimumAcceptableOddsCents(
      c.probability,
      c.prudentProbability,
      minEv,
    );
    if (!floor.ok)
      return { kind: 'SKIP', reason: 'PRUDENT_PROBABILITY_MISSING' };
    let offer: { operator: string; odds: number } | null = null;
    for (const op of operators) {
      const odds = c.offers[op];
      if (!priceAdmissible(odds, c.probability, c.prudentProbability, minEv))
        continue;
      if (!offer || compare(fractionOf(odds), fractionOf(offer.odds)) > 0)
        offer = { operator: op, odds };
    }
    if (!offer) continue;
    const selection: Selection = {
      market: c.market,
      outcome: c.outcome,
      operator: offer.operator,
      odds: offer.odds,
      minimumAcceptableOdds: Number(floor.value) / 100,
      probability: c.probability,
      prudentProbability: c.prudentProbability,
      ev: offer.odds * c.probability - 1,
      prudentEv: offer.odds * c.prudentProbability - 1,
      net: c.won ? offer.odds - 1 : -1,
    };
    if (
      !best ||
      compare(
        multiply(
          fractionOf(selection.odds),
          fractionOf(selection.prudentProbability),
        ),
        multiply(fractionOf(best.odds), fractionOf(best.prudentProbability)),
      ) > 0
    )
      best = selection;
  }
  return best ? { kind: 'BET', selection: best } : { kind: 'NO_BET' };
}
