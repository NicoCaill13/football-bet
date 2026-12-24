/**
 * Model in production, chosen by the Stage 2 comparison. Single source for the prediction runs
 * and for the evaluations that measure this same model.
 */
export const POISSON_MODEL_VERSION = 'poisson-independent-v1';

/** xiPerDay is the rounded decay of the half-life and takes precedence over it. */
export const CHAMPION_GOAL_MODEL = Object.freeze({
  halfLifeDays: 365,
  xiPerDay: 0.0019,
  nu: 0.01,
});

/** Both teams need at least this effective number of matches in the fit, else no prediction. */
export const MINIMUM_EFFECTIVE_SAMPLE_SIZE = 8;
