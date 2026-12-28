import { FORECAST_LEAGUES } from '../../domain/competition/competition-catalog';
import {
  CHAMPION_GOAL_MODEL,
  MINIMUM_EFFECTIVE_SAMPLE_SIZE,
} from '../models/champion';
import { GoalModelConfig } from '../forecast/goal-forecaster';

// v2: constant validation perimeter for grid selection, Elo skips reported.
// v3: margin removal methods. v4: dual time-scale challenger (DUAL_TEMPORAL).
// v5: consensus and output calibration (independent / with market).
// v6: consensus series persisted under their own model families; the dual time-scale challenger
//     is reported only (eta = 0 reproduces the champion, nothing new to archive).
export const COMPARISON_VERSION = 'champion-challenger-v6';
/** Availability perimeter of every comparison run. */
export const COMPARISON_MODE = 'ESTIMATED_SIMULATION' as const;

export interface ComparisonConfig {
  readonly competitions: readonly string[];
  readonly horizonsMinutes: readonly number[];
  readonly primaryHorizonMinutes: number;
  readonly validationSeasons: readonly string[];
  readonly testSeasons: readonly string[];
  readonly goalGrid: {
    readonly halfLifeDays: readonly number[];
    readonly regularization: readonly number[];
    readonly promotedTeamPrior: readonly boolean[];
  };
  /** Fixed (changes the predicted set, so not selected on Log-Loss); trade-off reported. */
  readonly minimumEffectiveSampleSize: number;
  readonly effectiveSampleSizeReport: readonly number[];
  readonly eloGrid: {
    readonly initialRating: number;
    readonly kFactors: readonly number[];
    readonly homeAdvantages: readonly number[];
    readonly seasonRegression: readonly number[];
  };
  /** Lot 2 champion (xi = 0.0019/day, nu = 0.01, neutral prior). */
  readonly champion: GoalModelConfig;
  /**
   * Dual time scale (spec 4): long scale = champion, blended with a short scale. eta = 0 is the
   * champion itself, so the grid always contains the reference.
   */
  readonly dualTemporalGrid: {
    readonly shortHalfLifeDays: readonly number[];
    readonly eta: readonly number[];
  };
}

export const DEFAULT_COMPARISON_CONFIG: ComparisonConfig = Object.freeze({
  competitions: FORECAST_LEAGUES,
  horizonsMinutes: [10, 60, 1440],
  primaryHorizonMinutes: 10,
  validationSeasons: ['2019-2020', '2020-2021', '2021-2022'],
  testSeasons: [
    '2022-2023',
    '2023-2024',
    '2024-2025',
    '2025-2026',
    '2026-2027',
  ],
  goalGrid: {
    halfLifeDays: [45, 90, 180, 365, 730],
    regularization: [0.0001, 0.001, 0.01, 0.1],
    promotedTeamPrior: [false, true],
  },
  minimumEffectiveSampleSize: MINIMUM_EFFECTIVE_SAMPLE_SIZE,
  effectiveSampleSizeReport: [5, 8, 12],
  eloGrid: {
    initialRating: 1500,
    kFactors: [10, 20, 30, 40],
    homeAdvantages: [40, 60, 80],
    seasonRegression: [0.1, 0.2, 0.3],
  },
  champion: { ...CHAMPION_GOAL_MODEL, promotedTeamPrior: false },
  dualTemporalGrid: {
    shortHalfLifeDays: [45, 60, 90],
    eta: [0, 0.1, 0.2, 0.3, 0.5],
  },
});
