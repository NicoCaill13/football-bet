import { FORECAST_LEAGUES } from '../../domain/competition/competition-catalog';
import { buildLeagueTimeline } from '../../domain/model/information-set';
import { DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES } from '../../domain/temporal/lock';
import { DEFAULT_MAX_TASK_DELAY_MINUTES } from '../../domain/temporal/publication';
import { createPoissonForecaster } from '../forecast/poisson-forecaster';
import {
  CHAMPION_GOAL_MODEL,
  MINIMUM_EFFECTIVE_SAMPLE_SIZE,
  POISSON_MODEL_VERSION,
} from '../models/champion';
import {
  PredictUpcomingReport,
  PublishConfig,
  PublishDeps,
  publishLeagues,
} from './publish-leagues';

export const PRE_MATCH_RUN_VERSION = 'pre-match-run-v1';

export interface PredictUpcomingConfig extends PublishConfig {
  /** Champion of the Lot 3 comparison (Poisson, half-life 365 days, nu = 0.01, no prior). */
  readonly model: {
    readonly halfLifeDays: number;
    readonly xiPerDay: number;
    readonly nu: number;
  };
  /** Both teams need at least this effective sample size in the fit, else no prediction. */
  readonly minimumEffectiveSampleSize: number;
}

export const DEFAULT_PREDICT_UPCOMING_CONFIG: PredictUpcomingConfig =
  Object.freeze({
    runVersion: PRE_MATCH_RUN_VERSION,
    competitions: FORECAST_LEAGUES,
    windowDays: 8,
    availabilityMode: 'PRODUCTION',
    model: CHAMPION_GOAL_MODEL,
    minimumEffectiveSampleSize: MINIMUM_EFFECTIVE_SAMPLE_SIZE,
    policy: {
      lockBeforeKickoffMinutes: DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES,
      maxTaskDelayMinutes: DEFAULT_MAX_TASK_DELAY_MINUTES,
    },
  });

const REASON_PREFIX = { FIT: 'FIT_FAILED:', TEAMS: '', MATRIX: 'MATRIX_' };

/** Stage 1 production run: the Poisson champion, reference on every league. */
export function predictUpcoming(
  deps: PublishDeps & { readonly config?: PredictUpcomingConfig },
): Promise<PredictUpcomingReport> {
  const config = deps.config ?? DEFAULT_PREDICT_UPCOMING_CONFIG;
  return publishLeagues(deps, {
    model: 'POISSON',
    modelVersion: POISSON_MODEL_VERSION,
    config,
    forecasterOf: (records) => {
      const forecaster = createPoissonForecaster(
        buildLeagueTimeline(records, config.availabilityMode),
        config.model,
      );
      return (target, decisionAt) => {
        const f = forecaster.forecast(target, decisionAt);
        if (!f.ok) return `${REASON_PREFIX[f.error.stage]}${f.error.error}`;
        return f.value.minEffectiveMatches < config.minimumEffectiveSampleSize
          ? 'INSUFFICIENT_EFFECTIVE_SAMPLE'
          : f.value.markets;
      };
    },
  });
}
