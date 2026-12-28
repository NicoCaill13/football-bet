import {
  assertForecastable,
  FORECAST_LEAGUES,
} from '../../domain/competition/competition-catalog';
import {
  buildLeagueTimeline,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import { DEFAULT_LOCK_BEFORE_KICKOFF_MINUTES } from '../../domain/temporal/lock';
import {
  DEFAULT_MAX_TASK_DELAY_MINUTES,
  PublicationPolicy,
} from '../../domain/temporal/publication';
import {
  CHAMPION_GOAL_MODEL,
  MINIMUM_EFFECTIVE_SAMPLE_SIZE,
  POISSON_MODEL_VERSION,
} from '../models/champion';
import { buildManifest } from '../manifests/manifest-builder';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource } from '../ports/league-data-source';
import { PredictionStore } from '../ports/prediction-store';
import { PublicationStore } from '../ports/publication-store';
import { CompetitionRun, publishWindow } from './publish-window';
import { createPoissonForecaster } from '../forecast/poisson-forecaster';

export const PRE_MATCH_RUN_VERSION = 'pre-match-run-v1';

export interface PredictUpcomingConfig {
  readonly runVersion: string;
  readonly competitions: readonly string[];
  /** Matches kicking off in (T, T + windowDays]. */
  readonly windowDays: number;
  readonly availabilityMode: AvailabilityMode;
  /** Champion of the Lot 3 comparison (Poisson, half-life 365 days, nu = 0.01, no prior). */
  readonly model: {
    readonly halfLifeDays: number;
    readonly xiPerDay: number;
    readonly nu: number;
  };
  /** Both teams need at least this effective sample size in the fit, else no prediction. */
  readonly minimumEffectiveSampleSize: number;
  readonly policy: PublicationPolicy;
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

export interface PredictUpcomingReport {
  readonly runVersion: string;
  readonly modelVersion: string;
  readonly engineVersion: string;
  readonly manifestId: string;
  readonly manifestSha256: string;
  readonly decisionAt: Instant;
  readonly windowEndAt: Instant;
  readonly competitions: readonly CompetitionRun[];
}

const REASON_PREFIX = { FIT: 'FIT_FAILED:', TEAMS: '', MATRIX: 'MATRIX_' };

/**
 * Stage 1 production run. T is the DATABASE clock read once at the start; every prediction is
 * computed on the information set at T (mode PRODUCTION: collectedAt <= T and availableAt <= T)
 * and goes through the atomic publication (FOR UPDATE, latest schedule, clock_timestamp() <
 * lockAt, delayed-task guard). Nothing is ever written after lockAt; a match already published
 * on the same schedule version and manifest is not recomputed.
 */
export async function predictUpcoming(deps: {
  readonly source: LeagueDataSource;
  readonly predictions: PredictionStore;
  readonly publications: PublicationStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config?: PredictUpcomingConfig;
}): Promise<PredictUpcomingReport> {
  const config = deps.config ?? DEFAULT_PREDICT_UPCOMING_CONFIG;
  assertForecastable(config.competitions);
  const decisionAt = await deps.publications.databaseNow();
  const windowEndAt = (decisionAt + config.windowDays * MS_PER_DAY) as Instant;

  const datasets = [];
  for (const code of config.competitions) {
    datasets.push(await deps.source.loadLeague(code));
  }
  const manifest = buildManifest({
    runKind: 'PRE_MATCH',
    engineVersion: deps.engineVersion,
    modelVersion: POISSON_MODEL_VERSION,
    config,
    datasets,
    hasher: deps.hasher,
  });
  const manifestId = await deps.predictions.saveManifest(manifest);
  const done = await deps.publications.publishedScheduleVersions(manifestId);

  const competitions: CompetitionRun[] = [];
  for (const dataset of datasets) {
    const forecaster = createPoissonForecaster(
      buildLeagueTimeline(dataset.records, config.availabilityMode),
      config.model,
    );
    const forecast = (
      target: LeagueMatchRecord,
    ): MarketProbabilities | string => {
      const f = forecaster.forecast(target, decisionAt);
      if (!f.ok) return `${REASON_PREFIX[f.error.stage]}${f.error.error}`;
      return f.value.minEffectiveMatches < config.minimumEffectiveSampleSize
        ? 'INSUFFICIENT_EFFECTIVE_SAMPLE'
        : f.value.markets;
    };
    competitions.push(
      await publishWindow({
        dataset,
        manifestId,
        done,
        decisionAt,
        windowEndAt,
        config,
        publications: deps.publications,
        model: 'POISSON',
        forecast,
      }),
    );
  }
  return {
    runVersion: config.runVersion,
    modelVersion: POISSON_MODEL_VERSION,
    engineVersion: deps.engineVersion,
    manifestId,
    manifestSha256: manifest.manifestSha256,
    decisionAt,
    windowEndAt,
    competitions,
  };
}
