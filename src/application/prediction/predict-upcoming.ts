import {
  assertForecastable,
  FORECAST_LEAGUES,
} from '../../domain/competition/competition-catalog';
import {
  buildLeagueTimeline,
  informationAt,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  fitPoisson,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import {
  extractMarkets,
  MarketProbabilities,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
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
import {
  BacktestDataSource,
  Hasher,
  PredictionStore,
} from '../ports/backtest-store';
import { PublicationStore } from '../ports/publication-store';
import { CompetitionRun, publishWindow } from './publish-window';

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

type FitEntry =
  | {
      readonly ok: true;
      readonly fit: PoissonFit;
      readonly teamIds: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

/**
 * Stage 1 production run. T is the DATABASE clock read once at the start; every prediction is
 * computed on the information set at T (mode PRODUCTION: collectedAt <= T and availableAt <= T)
 * and goes through the atomic publication (FOR UPDATE, latest schedule, clock_timestamp() <
 * lockAt, delayed-task guard). Nothing is ever written after lockAt; a match already published
 * on the same schedule version and manifest is not recomputed.
 */
export async function predictUpcoming(deps: {
  readonly source: BacktestDataSource;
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
    const timeline = buildLeagueTimeline(
      dataset.records,
      config.availabilityMode,
    );
    const fits = new Map<string, FitEntry>();
    const forecast = (
      target: LeagueMatchRecord,
    ): MarketProbabilities | string => {
      const info = informationAt(timeline, target, decisionAt, {
        xiPerDay: config.model.xiPerDay,
        nu: config.model.nu,
      });
      let entry = fits.get(info.key);
      if (!entry) {
        const { teamIds, problem } = info.build();
        const fit = fitPoisson(problem, DEFAULT_SOLVER_SETTINGS);
        entry = fit.ok
          ? { ok: true, fit: fit.value, teamIds }
          : { ok: false, error: fit.error };
        fits.set(info.key, entry);
      }
      if (!entry.ok) return `FIT_FAILED:${entry.error}`;
      const home = entry.teamIds.indexOf(target.homeTeamId);
      const away = entry.teamIds.indexOf(target.awayTeamId);
      const neff = entry.fit.diagnostics.effectiveMatches;
      if (
        Math.min(neff[home], neff[away]) < config.minimumEffectiveSampleSize
      ) {
        return 'INSUFFICIENT_EFFECTIVE_SAMPLE';
      }
      const rates = expectedGoals(entry.fit, home, away);
      const matrix = poissonScoreMatrix(rates.home, rates.away);
      return matrix.ok
        ? extractMarkets(matrix.value)
        : `MATRIX_${matrix.error}`;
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
