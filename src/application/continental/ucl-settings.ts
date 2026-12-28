import {
  CHAMPION_GOAL_MODEL,
  MINIMUM_EFFECTIVE_SAMPLE_SIZE,
} from '../models/champion';
import { ContinentalVariant } from './continental-model';

/** UCL model settings shared by the evaluation and the prediction run. */
export const UCL_MODEL_SETTINGS = Object.freeze({
  competition: 'UCL',
  /**
   * Leagues of the evaluated model. Fixed here, not read from the catalog: declaring or importing
   * another context league must not change the published forecasts. Adding one needs its own
   * evaluation (docs/api-football-evaluation-protocol.md).
   */
  strengthLeagues: ['L1', 'LL', 'PL', 'SA', 'BUN', 'PPL', 'DED'],
  national: {
    xiPerDay: CHAMPION_GOAL_MODEL.xiPerDay,
    nu: CHAMPION_GOAL_MODEL.nu,
  },
  minimumEffectiveSampleSize: MINIMUM_EFFECTIVE_SAMPLE_SIZE,
  minimumLeagueLinks: 5,
  /** Decision horizon at which training strengths are read. */
  primaryHorizonMinutes: 10,
});

/**
 * Settings frozen by the selection on 2024-2025. The test season cannot be read while this is
 * null, and is evaluated with exactly these settings.
 */
export const FROZEN_UCL_VARIANT: ContinentalVariant | null = {
  effects: 'SYMMETRIC',
  kappa: 0.1,
  halfLifeDays: 730,
};
