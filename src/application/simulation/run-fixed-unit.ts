import {
  comparePaired,
  PairedComparison,
  weekBlock,
} from '../../domain/evaluation/paired-comparison';
import { isOver25 } from '../../domain/model/metrics';
import {
  decideMatch,
  FIXED_UNIT_VERSION,
  OutcomeCandidate,
  Selection,
} from '../../domain/selection/fixed-unit';
import { CAPTURED_OUTCOMES, ExclusionCause } from '../bootstrap/run-bootstrap';
import { MarketQuote } from '../ports/market-data-source';

export interface SimulationEntry {
  readonly matchId: string;
  readonly competition: string;
  readonly kickoffAt: number;
  readonly homeGoals: number;
  readonly awayGoals: number;
  /** Captured outcomes, in CAPTURED_OUTCOMES order. */
  readonly probabilities: readonly number[];
  readonly prudent: readonly (number | null)[];
  /** Bootstrap draws in which the match was evaluated, and why it was left out of the others. */
  readonly successes?: number;
  readonly exclusions?: Readonly<Partial<Record<ExclusionCause, number>>>;
}

export interface FixedUnitConfig {
  readonly minEv: number;
  /** Operators whose raw prices are offers (aggregates such as averages are not offers). */
  readonly offerOperators: readonly string[];
  readonly phase: string;
}

export const DEFAULT_FIXED_UNIT_CONFIG: FixedUnitConfig = Object.freeze({
  minEv: 0.025,
  offerOperators: ['BET365', 'PINNACLE'],
  phase: 'PRE_CLOSING',
});

export interface FixedUnitLine {
  readonly matches: number;
  readonly bets: number;
  readonly wins: number;
  readonly noBet: number;
  readonly skipped: number;
  readonly staked: number;
  readonly net: number;
  readonly roi: number | null;
  readonly averageOdds: number | null;
  /** Mean net per bet against 0, weekly blocks (z > 0 means a positive return). */
  readonly netPerBet: PairedComparison;
}

export interface FixedUnitReport {
  readonly version: string;
  readonly config: FixedUnitConfig;
  readonly overall: FixedUnitLine;
  readonly byCompetition: Readonly<Record<string, FixedUnitLine>>;
  readonly byMarket: Readonly<Record<string, FixedUnitLine>>;
  readonly selections: readonly (Selection & {
    readonly matchId: string;
    readonly competition: string;
  })[];
  /** SKIP decisions with their bootstrap trace (successes and exclusion causes). */
  readonly skippedMatches: readonly {
    readonly matchId: string;
    readonly competition: string;
    readonly kickoffAt: number;
    readonly successes: number | null;
    readonly exclusions: Readonly<Partial<Record<ExclusionCause, number>>>;
  }[];
  readonly notes: readonly string[];
}

function won(outcome: string, hg: number, ag: number): boolean {
  switch (outcome) {
    case 'HOME_WIN':
      return hg > ag;
    case 'DRAW':
      return hg === ag;
    case 'AWAY_WIN':
      return hg < ag;
    case 'OVER':
      return isOver25(hg, ag);
    default:
      return !isOver25(hg, ag);
  }
}

/**
 * FIXED_UNIT reference simulation (spec 10.2, point 5): one virtual unit per selection, no
 * compounding and no cap; net = odds - 1 when won, -1 otherwise. Unevaluable matches are excluded
 * and counted. exposureSimulation stays disabled (formula under arbitration, spec 10 note).
 */
export function runFixedUnit(
  entries: readonly SimulationEntry[],
  quotes: ReadonlyMap<string, readonly MarketQuote[]>,
  config: FixedUnitConfig = DEFAULT_FIXED_UNIT_CONFIG,
): FixedUnitReport {
  type Row = {
    entry: SimulationEntry;
    decision: ReturnType<typeof decideMatch>;
  };
  const rows: Row[] = [];
  for (const entry of [...entries].sort((a, b) =>
    a.matchId < b.matchId ? -1 : 1,
  )) {
    const matchQuotes = quotes.get(entry.matchId) ?? [];
    const candidates: OutcomeCandidate[] = CAPTURED_OUTCOMES.map((o, k) => {
      const offers: Record<string, number> = {};
      for (const q of matchQuotes)
        if (
          q.market === o.market &&
          q.phase === config.phase &&
          config.offerOperators.includes(q.operator) &&
          q.prices[o.outcome] !== undefined
        )
          offers[q.operator] = q.prices[o.outcome];
      return {
        market: o.market,
        outcome: o.outcome,
        probability: entry.probabilities[k],
        prudentProbability: entry.prudent[k],
        offers,
        won: won(o.outcome, entry.homeGoals, entry.awayGoals),
      };
    });
    rows.push({ entry, decision: decideMatch(candidates, config.minEv) });
  }
  const line = (subset: readonly Row[]): FixedUnitLine => {
    const bets = subset.filter((r) => r.decision.kind === 'BET');
    const sel = bets.map((r) =>
      r.decision.kind === 'BET' ? r.decision.selection : null,
    ) as Selection[];
    const net = sel.reduce((s, x) => s + x.net, 0);
    return {
      matches: subset.length,
      bets: sel.length,
      wins: sel.filter((x) => x.net > 0).length,
      noBet: subset.filter((r) => r.decision.kind === 'NO_BET').length,
      skipped: subset.filter((r) => r.decision.kind === 'SKIP').length,
      staked: sel.length,
      net,
      roi: sel.length ? net / sel.length : null,
      averageOdds: sel.length
        ? sel.reduce((s, x) => s + x.odds, 0) / sel.length
        : null,
      netPerBet: comparePaired(
        bets.map((r, i) => ({
          block: weekBlock(r.entry.kickoffAt),
          lossA: sel[i].net,
          lossB: 0,
        })),
      ),
    };
  };
  const competitions = [
    ...new Set(rows.map((r) => r.entry.competition)),
  ].sort();
  const byMarket: Record<string, FixedUnitLine> = {};
  for (const market of ['MATCH_RESULT', 'OVER_UNDER_2_5'])
    byMarket[market] = line(
      rows.filter(
        (r) =>
          r.decision.kind === 'BET' && r.decision.selection.market === market,
      ),
    );
  return {
    version: FIXED_UNIT_VERSION,
    config,
    overall: line(rows),
    byCompetition: Object.fromEntries(
      competitions.map((c) => [
        c,
        line(rows.filter((r) => r.entry.competition === c)),
      ]),
    ),
    byMarket,
    selections: rows.flatMap((r) =>
      r.decision.kind === 'BET'
        ? [
            {
              ...r.decision.selection,
              matchId: r.entry.matchId,
              competition: r.entry.competition,
            },
          ]
        : [],
    ),
    skippedMatches: rows.flatMap((r) =>
      r.decision.kind === 'SKIP'
        ? [
            {
              matchId: r.entry.matchId,
              competition: r.entry.competition,
              kickoffAt: r.entry.kickoffAt,
              successes: r.entry.successes ?? null,
              exclusions: r.entry.exclusions ?? {},
            },
          ]
        : [],
    ),
    notes: [
      'Perimeter ESTIMATED_SIMULATION: CSV prices are provider-grouped and not timestamped at the decision instant; this is a historical reconstruction, not a STRICT result.',
      'P = independent calibrated consensus (frozen on validation); Plow = bootstrap quantile 0.1 per outcome (>= 285 successful draws), else SKIP.',
      'No BTTS bets: no BTTS odds in the CSVs. One bet per match at most; empty lists are valid.',
      'byMarket counts only matches with a bet in that market (matches = bets).',
    ],
  };
}
