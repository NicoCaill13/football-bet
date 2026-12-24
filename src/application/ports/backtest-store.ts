import { LeagueMatchRecord } from '../../domain/model/information-set';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';

/** Everything known about one league's history, with a stable fingerprint of what was read. */
export interface LeagueDataset {
  readonly competitionCode: string;
  readonly records: readonly LeagueMatchRecord[];
  /** Sorted "matchId|scheduleVersionId|resultVersionId|eligibilityVersionId" entries. */
  readonly versionEntries: readonly string[];
  /** Source artifacts behind the records (ids, for the manifest). */
  readonly artifactIds: readonly string[];
  /** Their SHA-256, sorted. */
  readonly artifactSha256: readonly string[];
}

export interface BacktestDataSource {
  /** `seasons` restricts what is read; other seasons are never loaded. Default: all. */
  loadLeague(
    competitionCode: string,
    seasons?: readonly string[],
  ): Promise<LeagueDataset>;
}

export interface ManifestRecord {
  readonly manifestSha256: string;
  readonly runKind: 'BACKTEST' | 'PRE_MATCH';
  readonly engineVersion: string;
  readonly modelVersion: string;
  readonly configSha256: string;
  readonly config: unknown;
  readonly datasetSha256: string;
  readonly numberConvention: string;
  readonly artifactIds: readonly string[];
}

/** Model families stored in Prediction.model (two Stage 2 consensus series, spec 9.1). */
export type PredictionModel =
  | 'POISSON'
  | 'DIXON_COLES'
  | 'ELO'
  | 'CONSENSUS_INDEPENDENT'
  | 'CONSENSUS_WITH_MARKET';

/** 1X2 only (Elo never predicts Over/Under or BTTS). */
export interface MatchResultProbabilities {
  readonly homeWin: number;
  readonly draw: number;
  readonly awayWin: number;
}

export interface PredictionRecord {
  readonly matchId: string;
  readonly scheduleVersionId: string;
  readonly scopeKey: string;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly probabilities: MarketProbabilities | MatchResultProbabilities;
}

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

export interface PredictionStore {
  /** Idempotent on manifestSha256; returns the manifest id. */
  saveManifest(manifest: ManifestRecord): Promise<string>;
  /** Writes immutable predictions, skipping (matchId, scopeKey, decisionAt) already stored. */
  savePredictions(
    manifestId: string,
    predictions: readonly PredictionRecord[],
    model?: PredictionModel,
  ): Promise<{ readonly inserted: number; readonly existing: number }>;
}

export interface Hasher {
  sha256(text: string): string;
}
