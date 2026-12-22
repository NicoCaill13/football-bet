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
  loadLeague(competitionCode: string): Promise<LeagueDataset>;
}

export interface ManifestRecord {
  readonly manifestSha256: string;
  readonly runKind: 'BACKTEST';
  readonly engineVersion: string;
  readonly modelVersion: string;
  readonly configSha256: string;
  readonly config: unknown;
  readonly datasetSha256: string;
  readonly numberConvention: string;
  readonly artifactIds: readonly string[];
}

export interface PredictionRecord {
  readonly matchId: string;
  readonly scheduleVersionId: string;
  readonly scopeKey: string;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly probabilities: MarketProbabilities;
}

export interface PredictionStore {
  /** Idempotent on manifestSha256; returns the manifest id. */
  saveManifest(manifest: ManifestRecord): Promise<string>;
  /** Writes immutable predictions, skipping (matchId, scopeKey, decisionAt) already stored. */
  savePredictions(
    manifestId: string,
    predictions: readonly PredictionRecord[],
  ): Promise<{ readonly inserted: number; readonly existing: number }>;
}

export interface Hasher {
  sha256(text: string): string;
}
