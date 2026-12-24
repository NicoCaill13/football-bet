import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import {
  checkRestitution,
  RestitutionRejection,
} from '../../domain/temporal/publication';
import { MatchResultProbabilities } from '../ports/prediction-store';
import {
  CompetitionCoverage,
  PublicationReader,
  PublishedPrediction,
} from '../ports/publication-store';

export interface RestitutedPrediction {
  readonly prediction: Omit<PublishedPrediction, 'probabilities'>;
  readonly status: 'ACTIVE' | RestitutionRejection;
  /** Only for ACTIVE predictions: probabilities are never returned at or after lockAt. */
  readonly probabilities: MarketProbabilities | MatchResultProbabilities | null;
}

export interface RestitutionReport {
  /** Database clock read AFTER the rows, so the lock check is never optimistic. */
  readonly checkedAt: Instant;
  readonly from: Instant;
  readonly to: Instant;
  readonly coverage: readonly CompetitionCoverage[];
  readonly pendingIdentities: Readonly<Record<string, number>>;
  readonly predictions: readonly RestitutedPrediction[];
}

/**
 * Restitution (CLI only, no HTTP server): latest pre-match prediction per match and model,
 * rechecked against the lock on every read with the database clock (checkRestitution).
 * The window starts lookbackDays before now so that expired predictions are listed, without
 * their probabilities.
 */
export async function restitutePredictions(deps: {
  readonly reader: PublicationReader;
  readonly windowDays: number;
  readonly lookbackDays: number;
  readonly lockBeforeKickoffMinutes: number;
}): Promise<RestitutionReport> {
  const start = await deps.reader.databaseNow();
  const from = (start - deps.lookbackDays * MS_PER_DAY) as Instant;
  const to = (start + deps.windowDays * MS_PER_DAY) as Instant;
  const rows = await deps.reader.listLatestPublished(from, to);
  const coverage = await deps.reader.coverage(start, to);
  const pendingIdentities = await deps.reader.pendingIdentities();
  const checkedAt = await deps.reader.databaseNow();
  const predictions = rows.map(({ probabilities, ...prediction }) => {
    const check = checkRestitution({
      predictionScheduleVersionId: prediction.scheduleVersionId,
      predictionLockAt: prediction.lockAt,
      latestScheduleVersionId: prediction.latestScheduleVersionId,
      latestSchedule: prediction.latestSchedule,
      now: checkedAt,
      lockBeforeKickoffMinutes: deps.lockBeforeKickoffMinutes,
    });
    return check.ok
      ? { prediction, status: 'ACTIVE' as const, probabilities }
      : { prediction, status: check.error, probabilities: null };
  });
  return { checkedAt, from, to, coverage, pendingIdentities, predictions };
}
