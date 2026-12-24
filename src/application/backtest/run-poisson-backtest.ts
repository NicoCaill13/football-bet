import {
  assertForecastable,
  FORECAST_LEAGUES,
} from '../../domain/competition/competition-catalog';
import { buildScopeKey } from '../../domain/identity/identity-resolution';
import {
  buildLeagueTimeline,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  MetricSummary,
  scorePrediction,
  summarize,
} from '../../domain/model/metrics';
import {
  DEFAULT_SOLVER_SETTINGS,
  FitError,
  POISSON_SOLVER_VERSION,
} from '../../domain/model/poisson-fit';
import { RESIDUAL_MASS_LIMIT } from '../../domain/model/score-matrix';
import { AvailabilityMode } from '../../domain/temporal/availability';
import {
  BacktestDataSource,
  Hasher,
  LeagueDataset,
  PredictionRecord,
  PredictionStore,
} from '../ports/backtest-store';
import { buildManifest } from '../manifests/manifest-builder';
import { CHAMPION_GOAL_MODEL, POISSON_MODEL_VERSION } from '../models/champion';
import { evaluatedMatch } from '../forecast/evaluated-rows';
import { createPoissonForecaster } from '../forecast/poisson-forecaster';
import { tally } from '../../domain/shared/tally';

export interface PoissonBacktestConfig {
  readonly competitions: readonly string[];
  /** Minutes before kickoff; the first listed horizon is the principal one. */
  readonly horizonsMinutes: readonly number[];
  readonly xiPerDay: number;
  readonly nu: number;
  /** w = 0 (goals only) and neutral prior b0 = 0 in this lot. */
  readonly xgWeight: 0;
}

export const DEFAULT_POISSON_BACKTEST_CONFIG: PoissonBacktestConfig =
  Object.freeze({
    competitions: FORECAST_LEAGUES,
    horizonsMinutes: [10, 60, 1440],
    xiPerDay: CHAMPION_GOAL_MODEL.xiPerDay,
    nu: CHAMPION_GOAL_MODEL.nu,
    xgWeight: 0,
  });

/** Strict = OBSERVED only (prospective); estimated = historical reconstruction. */
export const PERIMETERS: readonly { name: string; mode: AvailabilityMode }[] = [
  { name: 'STRICT', mode: 'PROSPECTIVE' },
  { name: 'ESTIMATED_SIMULATION', mode: 'ESTIMATED_SIMULATION' },
];

export interface HorizonReport {
  readonly horizonMinutes: number;
  readonly principal: boolean;
  readonly predictions: number;
  readonly skipped: Readonly<Record<string, number>>;
  readonly fits: number;
  readonly fitFailures: Readonly<Partial<Record<FitError, number>>>;
  readonly matchResult: MetricSummary;
  readonly overUnder25: MetricSummary;
  readonly btts: MetricSummary;
  /** Share of predictions whose target schedule availability is ESTIMATED (reconstruction). */
  readonly estimatedInputShare: number | null;
  readonly maxIterations: number;
  readonly maxGradient: number | null;
}

export interface LeagueReport {
  readonly competitionCode: string;
  readonly perimeter: string;
  readonly horizons: readonly HorizonReport[];
}

export interface PoissonBacktestReport {
  readonly manifestSha256: string;
  readonly manifestId: string;
  readonly engineVersion: string;
  readonly modelVersion: string;
  readonly configSha256: string;
  readonly datasetSha256: string;
  readonly leagues: readonly LeagueReport[];
  readonly persisted: { readonly inserted: number; readonly existing: number };
  /** Odds carry no timestamps: closing-line value is not computable. */
  readonly clv: null;
}

function horizonLabel(minutes: number): string {
  return minutes % 60 === 0 ? `H-${minutes / 60}h` : `H-${minutes}min`;
}

function runLeagueHorizon(
  timeline: LeagueTimeline,
  dataset: LeagueDataset,
  horizon: number,
  config: PoissonBacktestConfig,
  perimeter: string,
): { report: HorizonReport; predictions: PredictionRecord[] } {
  const skipped: Record<string, number> = {};
  const mr: { logLoss: number; brier: number }[] = [];
  const ou: { logLoss: number; brier: number }[] = [];
  const bt: { logLoss: number; brier: number }[] = [];
  const predictions: PredictionRecord[] = [];
  let estimatedInputs = 0;
  const forecaster = createPoissonForecaster(timeline, config);
  const targets = [...dataset.records].sort(
    (a, b) =>
      a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
      (a.matchId < b.matchId ? -1 : 1),
  );
  for (const target of targets) {
    const decision = evaluatedMatch(target, horizon, timeline.mode);
    if (!decision.ok) {
      tally(skipped, decision.reason);
      continue;
    }
    const { match } = decision;
    const forecast = forecaster.forecast(target, match.decisionAt);
    if (!forecast.ok) {
      const { stage, error } = forecast.error;
      tally(skipped, stage === 'FIT' ? 'FIT_FAILED' : error);
      continue;
    }
    const probabilities = forecast.value.markets;
    const scores = scorePrediction(
      probabilities,
      match.homeGoals,
      match.awayGoals,
    );
    mr.push(scores.matchResult);
    ou.push(scores.overUnder25);
    bt.push(scores.btts);
    if (target.schedule.availabilityQuality === 'ESTIMATED') {
      estimatedInputs += 1;
    }
    predictions.push({
      matchId: match.matchId,
      scheduleVersionId: match.scheduleVersionId,
      scopeKey: buildScopeKey({
        competition: dataset.competitionCode,
        horizon: horizonLabel(horizon),
        perimeter,
      }),
      decisionAt: match.decisionAt,
      lockAt: match.lockAt,
      probabilities,
    });
  }
  const fits = forecaster.fits();
  const fitFailures: Partial<Record<FitError, number>> = {};
  const diagnostics = fits.flatMap((fit) => {
    if (fit.ok) return [fit.value.diagnostics];
    tally(fitFailures, fit.error);
    return [];
  });
  return {
    predictions,
    report: {
      horizonMinutes: horizon,
      principal: horizon === config.horizonsMinutes[0],
      predictions: predictions.length,
      skipped,
      fits: fits.length,
      fitFailures,
      matchResult: summarize(mr),
      overUnder25: summarize(ou),
      btts: summarize(bt),
      estimatedInputShare:
        predictions.length === 0 ? null : estimatedInputs / predictions.length,
      maxIterations: Math.max(0, ...diagnostics.map((d) => d.iterations)),
      maxGradient:
        diagnostics.length === 0
          ? null
          : Math.max(...diagnostics.map((d) => d.gradientMaxAbs)),
    },
  };
}

/**
 * Chronological Poisson backtest. Each prediction uses only information available at its
 * decision instant T = kickoff - horizon, with T < lockAt enforced in the domain. Same pipeline
 * and per-league parameters for every competition; no competition-specific branch.
 */
export async function runPoissonBacktest(deps: {
  readonly source: BacktestDataSource;
  readonly store: PredictionStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config?: PoissonBacktestConfig;
}): Promise<PoissonBacktestReport> {
  const config = deps.config ?? DEFAULT_POISSON_BACKTEST_CONFIG;
  assertForecastable(config.competitions);
  const datasets: LeagueDataset[] = [];
  for (const code of config.competitions) {
    datasets.push(await deps.source.loadLeague(code));
  }
  const fullConfig = {
    model: 'POISSON',
    modelVersion: POISSON_MODEL_VERSION,
    solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
    residualMassLimit: RESIDUAL_MASS_LIMIT,
    ...config,
    perimeters: PERIMETERS.map((p) => p.name),
    priorCentre: 'NEUTRAL_ZERO',
  };
  const manifest = buildManifest({
    runKind: 'BACKTEST',
    engineVersion: deps.engineVersion,
    modelVersion: POISSON_MODEL_VERSION,
    config: fullConfig,
    datasets,
    hasher: deps.hasher,
  });
  const { manifestSha256, configSha256, datasetSha256 } = manifest;
  const manifestId = await deps.store.saveManifest(manifest);

  const leagues: LeagueReport[] = [];
  let inserted = 0;
  let existing = 0;
  for (const dataset of datasets) {
    for (const perimeter of PERIMETERS) {
      const timeline = buildLeagueTimeline(dataset.records, perimeter.mode);
      const horizons: HorizonReport[] = [];
      const predictions: PredictionRecord[] = [];
      for (const horizon of config.horizonsMinutes) {
        const r = runLeagueHorizon(
          timeline,
          dataset,
          horizon,
          config,
          perimeter.name,
        );
        horizons.push(r.report);
        predictions.push(...r.predictions);
      }
      const saved = await deps.store.savePredictions(manifestId, predictions);
      inserted += saved.inserted;
      existing += saved.existing;
      leagues.push({
        competitionCode: dataset.competitionCode,
        perimeter: perimeter.name,
        horizons,
      });
    }
  }
  return {
    manifestSha256,
    manifestId,
    engineVersion: deps.engineVersion,
    modelVersion: POISSON_MODEL_VERSION,
    configSha256,
    datasetSha256,
    leagues,
    persisted: { inserted, existing },
    clv: null,
  };
}
