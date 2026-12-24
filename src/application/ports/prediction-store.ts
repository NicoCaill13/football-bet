import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';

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
