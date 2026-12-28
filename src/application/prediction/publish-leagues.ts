import { assertForecastable } from '../../domain/competition/competition-catalog';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import { PublicationPolicy } from '../../domain/temporal/publication';
import { buildManifest } from '../manifests/manifest-builder';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource } from '../ports/league-data-source';
import { PredictionModel, PredictionStore } from '../ports/prediction-store';
import { PublicationStore } from '../ports/publication-store';
import { CompetitionRun, publishWindow } from './publish-window';

export interface PublishDeps {
  readonly source: LeagueDataSource;
  readonly predictions: PredictionStore;
  readonly publications: PublicationStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
}

export interface PublishConfig {
  readonly runVersion: string;
  readonly competitions: readonly string[];
  /** Matches kicking off in (T, T + windowDays]. */
  readonly windowDays: number;
  readonly availabilityMode: AvailabilityMode;
  readonly policy: PublicationPolicy;
}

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

/**
 * Pre-match run of one model over several leagues, under its own manifest. T is the DATABASE
 * clock read once at the start; every prediction is computed on the information set at T (mode
 * PRODUCTION: collectedAt <= T and availableAt <= T) and goes through the atomic publication (FOR
 * UPDATE, latest schedule, clock_timestamp() < lockAt, delayed-task guard). Nothing is ever
 * written after lockAt; a match already published on the same schedule version and manifest is
 * not recomputed.
 */
export async function publishLeagues(
  deps: PublishDeps,
  run: {
    readonly model: PredictionModel;
    readonly modelVersion: string;
    /** Recorded in the manifest as is. */
    readonly config: PublishConfig;
    /** Forecaster of one league: a forecast, or the reason why there is none. */
    readonly forecasterOf: (
      records: readonly LeagueMatchRecord[],
    ) => (
      target: LeagueMatchRecord,
      decisionAt: Instant,
    ) => MarketProbabilities | string;
  },
): Promise<PredictUpcomingReport> {
  const { config, modelVersion } = run;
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
    modelVersion,
    config,
    datasets,
    hasher: deps.hasher,
  });
  const manifestId = await deps.predictions.saveManifest(manifest);
  const done = await deps.publications.publishedScheduleVersions(manifestId);

  const competitions: CompetitionRun[] = [];
  for (const dataset of datasets) {
    const forecast = run.forecasterOf(dataset.records);
    competitions.push(
      await publishWindow({
        dataset,
        manifestId,
        done,
        decisionAt,
        windowEndAt,
        config,
        publications: deps.publications,
        model: run.model,
        forecast: (target) => forecast(target, decisionAt),
      }),
    );
  }
  return {
    runVersion: config.runVersion,
    modelVersion,
    engineVersion: deps.engineVersion,
    manifestId,
    manifestSha256: manifest.manifestSha256,
    decisionAt,
    windowEndAt,
    competitions,
  };
}
