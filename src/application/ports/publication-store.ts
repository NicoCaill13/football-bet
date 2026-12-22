import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { Result } from '../../domain/shared/result';
import {
  PublicationPolicy,
  PublicationRejection,
} from '../../domain/temporal/publication';
import { MatchResultProbabilities, PredictionModel } from './backtest-store';

export interface PublicationRequest {
  /** Manifest of runKind PRE_MATCH. */
  readonly manifestId: string;
  readonly matchId: string;
  /** Schedule version the prediction was computed on. */
  readonly scheduleVersionId: string;
  readonly model: PredictionModel;
  readonly scopeKey: string;
  /** Instant T at which the computation started (its information set). */
  readonly decisionAt: Instant;
  readonly probabilities: MarketProbabilities | MatchResultProbabilities;
}

export type PublishRejection =
  | PublicationRejection
  | 'MATCH_NOT_FOUND'
  | 'ALREADY_PUBLISHED'
  | 'REJECTED_BY_DATABASE_GUARD';

export interface PublicationStore {
  /**
   * Atomic pre-match publication: one transaction that locks the Match row, reads the latest
   * schedule version and the database clock, applies decidePublication, then inserts the
   * immutable prediction. Nothing is written when the decision is a rejection.
   */
  publish(
    request: PublicationRequest,
    policy: PublicationPolicy,
  ): Promise<
    Result<
      { readonly predictionId: string; readonly lockAt: Instant },
      PublishRejection
    >
  >;
}
