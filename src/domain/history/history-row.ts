import { CivilDate } from '../shared/instant';
import { Kickoff } from '../temporal/lock';

/** Provider-independent shape of one historical match row, as produced by a source adapter. */
export type MarketCode = 'MATCH_RESULT' | 'OVER_UNDER_2_5';
export type OutcomeCode = 'HOME_WIN' | 'DRAW' | 'AWAY_WIN' | 'OVER' | 'UNDER';
export type PricePhase = 'PRE_CLOSING' | 'CLOSING';
export type OperatorCode =
  'BET365' | 'PINNACLE' | 'MARKET_AVERAGE' | 'MARKET_AVERAGE_BETBRAIN';

export interface HistoryOdds {
  readonly operator: OperatorCode;
  readonly market: MarketCode;
  readonly phase: PricePhase;
  /** Normalized exact decimal strings; every outcome of the market present and > 1. */
  readonly prices: Readonly<Partial<Record<OutcomeCode, string>>>;
}

export interface HistoryRow {
  readonly line: number;
  /** Provider competition code as delivered (e.g. "F1"). */
  readonly division: string;
  readonly date: CivilDate;
  readonly kickoff: Kickoff;
  readonly homeTeamName: string;
  readonly awayTeamName: string;
  /** Regulation-time score; null when the match has not been played yet. */
  readonly score: { readonly home: number; readonly away: number } | null;
  readonly odds: readonly HistoryOdds[];
}

export interface HistoryAnomaly {
  readonly line: number;
  readonly code: string;
  readonly detail: string;
}
