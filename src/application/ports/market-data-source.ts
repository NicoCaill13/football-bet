export type MarketCode = 'MATCH_RESULT' | 'OVER_UNDER_2_5' | 'BTTS';

/** One complete-or-partial bookmaker market as stored (provider-grouped, never timestamped). */
export interface MarketQuote {
  readonly operator: string;
  readonly market: MarketCode;
  readonly phase: string;
  readonly prices: Readonly<Record<string, number>>;
}

export interface MarketDataSource {
  /** Quotes by matchId for one competition. */
  loadMarketQuotes(
    competitionCode: string,
  ): Promise<ReadonlyMap<string, readonly MarketQuote[]>>;
}
