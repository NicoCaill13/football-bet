import { buildScopeKey } from '../../domain/identity/identity-resolution';
import { PredictionRecord } from '../ports/prediction-store';
import { EvaluatedMatch } from './evaluated-rows';

export const horizonLabel = (minutes: number): string =>
  minutes % 60 === 0 ? `H-${minutes / 60}h` : `H-${minutes}min`;

/** Builds the archived predictions of one horizon and perimeter. */
export function predictionRecorder(horizon: string, perimeter: string) {
  return (
    match: EvaluatedMatch,
    competition: string,
    probabilities: PredictionRecord['probabilities'],
  ): PredictionRecord => ({
    matchId: match.matchId,
    scheduleVersionId: match.scheduleVersionId,
    scopeKey: buildScopeKey({ competition, horizon, perimeter }),
    decisionAt: match.decisionAt,
    lockAt: match.lockAt,
    probabilities,
  });
}
