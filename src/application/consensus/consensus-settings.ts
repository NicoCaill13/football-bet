import { EloConfig } from '../../domain/model/elo';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { MINIMUM_EFFECTIVE_SAMPLE_SIZE } from '../models/champion';

export type ConsensusMember = 'POISSON' | 'DIXON_COLES' | 'ELO';

/** One market: P = sum_i w_i P_i, then the output calibration [a, b_1, ..., b_{K-1}]. */
export interface ConsensusPool {
  readonly weights: Readonly<Partial<Record<ConsensusMember, number>>>;
  readonly calibration: readonly number[];
}

export interface ConsensusSettings {
  readonly goalModel: GoalModelConfig;
  readonly elo: EloConfig;
  readonly minimumEffectiveSampleSize: number;
  /** Outcome order: home, draw, away. */
  readonly matchResult: ConsensusPool;
  /** Outcome order: over, under. */
  readonly overUnder25: ConsensusPool;
  /** Outcome order: yes, no. */
  readonly btts: ConsensusPool;
  readonly provenance: {
    readonly engineCommit: string;
    readonly horizon: string;
    readonly validationSeasons: readonly string[];
    readonly validationMatches: number;
    readonly calibrationVersion: string;
  };
}

/**
 * CONSENSUS_INDEPENDENT (no odds), frozen as archived by the Stage 2 comparison. Never refitted
 * in production: another value needs its own evaluation and its own version.
 *
 * Measured at H-10min, H-1h and H-24h only. Publication happens up to 8 days before kickoff, a
 * lead time that has not been evaluated.
 */
export const CONSENSUS_INDEPENDENT_SETTINGS: ConsensusSettings = Object.freeze({
  goalModel: { halfLifeDays: 365, nu: 0.01, promotedTeamPrior: false },
  elo: {
    initialRating: 1500,
    k: 10,
    homeAdvantage: 40,
    seasonRegression: 0.2,
  },
  minimumEffectiveSampleSize: MINIMUM_EFFECTIVE_SAMPLE_SIZE,
  matchResult: {
    weights: {
      POISSON: 0,
      DIXON_COLES: 0.713088189702404,
      ELO: 0.28691181029761026,
    },
    calibration: [1.091408958250132, 0.11311343027705677, 0.12050008287184369],
  },
  overUnder25: {
    weights: { POISSON: 0.5, DIXON_COLES: 0.5 },
    calibration: [0.8276002777343456, -0.05682440345672294],
  },
  btts: {
    weights: { POISSON: 0, DIXON_COLES: 1 },
    calibration: [0.7016990645059312, -0.08932058807583904],
  },
  provenance: {
    engineCommit: '32360f2',
    horizon: 'H-10min',
    validationSeasons: ['2019-2020', '2020-2021', '2021-2022'],
    validationMatches: 5218,
    calibrationVersion: 'platt-multinomial-newton-v2',
  },
});
