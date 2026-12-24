import {
  assertForecastable,
  isForecastLeague,
} from '../../domain/competition/competition-catalog';
import { CONTINENTAL_FIT_VERSION } from '../../domain/model/continental-fit';
import {
  buildLeagueTimeline,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { NationalStrengths } from '../../domain/model/national-strengths';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import {
  buildContinentalModel,
  ContinentalVariant,
  variantKey,
} from '../continental/continental-model';
import {
  FROZEN_UCL_VARIANT,
  UCL_EVALUATION_CONFIG,
} from '../continental/evaluate-continental';
import { buildManifest } from '../manifests/manifest-builder';
import {
  BacktestDataSource,
  Hasher,
  LeagueDataset,
  PredictionStore,
} from '../ports/backtest-store';
import { PublicationStore } from '../ports/publication-store';
import {
  DEFAULT_PREDICT_UPCOMING_CONFIG,
  PredictUpcomingConfig,
  PredictUpcomingReport,
} from './predict-upcoming';
import { publishWindow } from './publish-window';

export const CONTINENTAL_RUN_VERSION = 'pre-match-continental-run-v1';

export interface PredictContinentalConfig extends Pick<
  PredictUpcomingConfig,
  | 'runVersion'
  | 'windowDays'
  | 'availabilityMode'
  | 'minimumEffectiveSampleSize'
  | 'policy'
> {
  readonly competition: string;
  readonly strengthLeagues: readonly string[];
  /** Only matches between two of these leagues are published. */
  readonly openLeagues: readonly string[];
  readonly national: { readonly xiPerDay: number; readonly nu: number };
  readonly minimumLeagueLinks: number;
  readonly trainingHorizonMinutes: number;
  readonly variant: ContinentalVariant | null;
}

/** Settings evaluated once on 2025-2026, unchanged. */
export const UCL_PREDICT_CONFIG: PredictContinentalConfig = Object.freeze({
  runVersion: CONTINENTAL_RUN_VERSION,
  competition: UCL_EVALUATION_CONFIG.competition,
  strengthLeagues: UCL_EVALUATION_CONFIG.strengthLeagues,
  openLeagues: UCL_EVALUATION_CONFIG.strengthLeagues.filter(isForecastLeague),
  windowDays: DEFAULT_PREDICT_UPCOMING_CONFIG.windowDays,
  availabilityMode: DEFAULT_PREDICT_UPCOMING_CONFIG.availabilityMode,
  national: UCL_EVALUATION_CONFIG.national,
  minimumEffectiveSampleSize: UCL_EVALUATION_CONFIG.minimumEffectiveSampleSize,
  minimumLeagueLinks: UCL_EVALUATION_CONFIG.minimumLeagueLinks,
  trainingHorizonMinutes: UCL_EVALUATION_CONFIG.primaryHorizonMinutes,
  variant: FROZEN_UCL_VARIANT,
  policy: DEFAULT_PREDICT_UPCOMING_CONFIG.policy,
});

/** What the system held at T: anything collected later is removed before any reconstruction. */
function collectedBy(
  records: readonly LeagueMatchRecord[],
  at: Instant,
): LeagueMatchRecord[] {
  return records
    .filter((r) => r.schedule.collectedAt <= at)
    .map((r) =>
      r.result && r.result.collectedAt > at ? { ...r, result: null } : r,
    );
}

/**
 * Production run of the continental model, under its own manifest. T is the database clock.
 * Target strengths and continental results use what was collected by T. Past matches keep the
 * strengths of their own date: those are rebuilt from data collected by T with the estimated
 * availability used in the evaluation, since the system did not exist at that date.
 */
export async function predictContinentalUpcoming(deps: {
  readonly source: BacktestDataSource;
  readonly predictions: PredictionStore;
  readonly publications: PublicationStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config?: PredictContinentalConfig;
}): Promise<PredictUpcomingReport> {
  const config = deps.config ?? UCL_PREDICT_CONFIG;
  assertForecastable([config.competition], 'CONTINENTAL_PIPELINE');
  assertForecastable(config.openLeagues);
  const { variant } = config;
  if (!variant) throw new Error('No frozen continental settings.');
  const decisionAt = await deps.publications.databaseNow();
  const windowEndAt = (decisionAt + config.windowDays * MS_PER_DAY) as Instant;

  const cup = await deps.source.loadLeague(config.competition);
  const leagues: LeagueDataset[] = [];
  for (const code of config.strengthLeagues) {
    leagues.push(await deps.source.loadLeague(code));
  }
  const strengths = (mode: AvailabilityMode) =>
    new NationalStrengths(
      leagues.map((l) => ({
        code: l.competitionCode,
        timeline: buildLeagueTimeline(collectedBy(l.records, decisionAt), mode),
      })),
      {
        ...config.national,
        minimumEffectiveSampleSize: config.minimumEffectiveSampleSize,
      },
    );
  const current = strengths(config.availabilityMode);
  const model = buildContinentalModel({
    records: cup.records,
    mode: config.availabilityMode,
    trainingStrengths: strengths('ESTIMATED_SIMULATION'),
    leagueCodes: config.strengthLeagues,
    minimumLeagueLinks: config.minimumLeagueLinks,
    trainingHorizonMinutes: config.trainingHorizonMinutes,
    variants: [variant],
  });
  const forecast = (
    target: LeagueMatchRecord,
  ): MarketProbabilities | string => {
    const f = model.forecast(target, decisionAt, current);
    if (typeof f === 'string') return f;
    return [f.homeLeague, f.awayLeague].every((l) =>
      config.openLeagues.includes(l),
    )
      ? f.variants[variantKey(variant)].poisson
      : 'CONTEXT_LEAGUE_NOT_OPEN';
  };

  const manifest = buildManifest({
    runKind: 'PRE_MATCH',
    engineVersion: deps.engineVersion,
    modelVersion: CONTINENTAL_FIT_VERSION,
    config,
    datasets: [cup, ...leagues],
    hasher: deps.hasher,
  });
  const manifestId = await deps.predictions.saveManifest(manifest);
  const done = await deps.publications.publishedScheduleVersions(manifestId);
  const run = await publishWindow({
    dataset: cup,
    manifestId,
    done,
    decisionAt,
    windowEndAt,
    config,
    publications: deps.publications,
    forecast,
  });
  return {
    runVersion: config.runVersion,
    modelVersion: CONTINENTAL_FIT_VERSION,
    engineVersion: deps.engineVersion,
    manifestId,
    manifestSha256: manifest.manifestSha256,
    decisionAt,
    windowEndAt,
    competitions: [run],
  };
}
