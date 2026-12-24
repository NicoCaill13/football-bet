import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { Result } from '../../domain/shared/result';
import { ScheduleForPublication } from '../../domain/temporal/lock';
import {
  PublicationPolicy,
  PublicationRejection,
} from '../../domain/temporal/publication';
import { MatchResultProbabilities, PredictionModel } from './prediction-store';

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
  /** Database clock (clock_timestamp()): the clock that decides publication and restitution. */
  databaseNow(): Promise<Instant>;
  /** "matchId|scheduleVersionId" pairs already published under this manifest. */
  publishedScheduleVersions(manifestId: string): Promise<ReadonlySet<string>>;
}

/** Latest pre-match prediction of one match for one model, with the match's latest schedule. */
export interface PublishedPrediction {
  readonly predictionId: string;
  readonly manifestSha256: string;
  readonly competitionCode: string;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly model: PredictionModel;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly scheduleVersionId: string;
  readonly latestScheduleVersionId: string;
  readonly latestSchedule: ScheduleForPublication;
  readonly probabilities: MarketProbabilities | MatchResultProbabilities;
}

export interface CompetitionCoverage {
  readonly competitionCode: string;
  /** Matches whose latest schedule kicks off in the window. */
  readonly upcoming: number;
  /** Of which SCHEDULED with a confirmed time (publishable slot). */
  readonly confirmed: number;
}

export interface PublicationReader {
  databaseNow(): Promise<Instant>;
  /** Latest PRE_MATCH prediction per (match, model) for matches kicking off in [from, to]. */
  listLatestPublished(
    from: Instant,
    to: Instant,
  ): Promise<PublishedPrediction[]>;
  coverage(from: Instant, to: Instant): Promise<CompetitionCoverage[]>;
  /** Pending identity-resolution entries by provider code. */
  pendingIdentities(): Promise<Readonly<Record<string, number>>>;
}
