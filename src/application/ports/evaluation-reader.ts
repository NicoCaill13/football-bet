import { ForecastProbabilities } from '../../domain/evaluation/published-evaluation';
import { Instant } from '../../domain/shared/instant';
import { ResultKind } from '../../domain/shared/result-kind';
import { ScheduleStatus } from '../../domain/temporal/lock';
import { PredictionModel } from './prediction-store';

/** Last PRE_MATCH prediction of one match for one model. */
export interface OfficialPrediction {
  readonly matchId: string;
  readonly competitionCode: string;
  readonly seasonLabel: string;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly model: PredictionModel;
  readonly modelVersion: string;
  readonly decisionAt: Instant;
  /** Kickoff of the schedule version the prediction was computed on. */
  readonly predictedKickoffAt: Instant;
  readonly latestSchedule: {
    readonly status: ScheduleStatus;
    readonly scheduledKickoffAt: Instant;
  };
  readonly probabilities: ForecastProbabilities;
}

/** One stored version of a result, with the current schedule and eligibility of its match. */
export interface ResultVersion {
  readonly matchId: string;
  readonly competitionCode: string;
  readonly version: number;
  readonly kind: ResultKind;
  readonly homeGoals: number | null;
  readonly awayGoals: number | null;
  readonly availableAt: Instant;
  readonly availabilityEstimated: boolean;
  readonly latestKickoffAt: Instant;
  readonly eligibleForEvaluation: boolean;
}

export interface EvaluationSnapshot {
  /** Database clock. */
  readonly now: Instant;
  readonly predictions: readonly OfficialPrediction[];
  /** Ascending versions of each match. */
  readonly results: readonly ResultVersion[];
}

export interface EvaluationReader {
  /** One consistent, read-only view of the given competitions. */
  read(competitionCodes: readonly string[]): Promise<EvaluationSnapshot>;
}
