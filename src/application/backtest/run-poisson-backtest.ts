import { buildScopeKey } from '../../domain/identity/identity-resolution';
import {
  buildLeagueTimeline,
  decisionFor,
  informationAt,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  MetricSummary,
  scorePrediction,
  summarize,
} from '../../domain/model/metrics';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  FitError,
  fitPoisson,
  POISSON_SOLVER_VERSION,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import {
  extractMarkets,
  poissonScoreMatrix,
  RESIDUAL_MASS_LIMIT,
} from '../../domain/model/score-matrix';
import {
  canonicalJson,
  NUMBER_CONVENTION,
} from '../../domain/shared/canonical-json';
import { AvailabilityMode } from '../../domain/temporal/availability';
import {
  BacktestDataSource,
  Hasher,
  LeagueDataset,
  PredictionRecord,
  PredictionStore,
} from '../ports/backtest-store';

export const POISSON_MODEL_VERSION = 'poisson-independent-v1';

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
    competitions: ['L1', 'LL', 'PL', 'SA', 'BUN'],
    horizonsMinutes: [10, 60, 1440],
    xiPerDay: 0.0019,
    nu: 0.01,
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
  const fitFailures: Partial<Record<FitError, number>> = {};
  const cache = new Map<
    string,
    { ok: true; fit: PoissonFit; teamIds: readonly string[] } | { ok: false }
  >();
  const mr: { logLoss: number; brier: number }[] = [];
  const ou: { logLoss: number; brier: number }[] = [];
  const bt: { logLoss: number; brier: number }[] = [];
  const predictions: PredictionRecord[] = [];
  let estimatedInputs = 0;
  let maxIterations = 0;
  let maxGradient: number | null = null;
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const targets = [...dataset.records].sort(
    (a, b) =>
      a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
      (a.matchId < b.matchId ? -1 : 1),
  );
  for (const target of targets) {
    const decision = decisionFor(target, horizon, timeline.mode);
    if (!decision.ok) {
      skip(decision.reason);
      continue;
    }
    const info = informationAt(timeline, target, decision.decisionAt, config);
    let entry = cache.get(info.key);
    if (!entry) {
      const { teamIds, problem } = info.build();
      const fit = fitPoisson(problem, DEFAULT_SOLVER_SETTINGS);
      if (fit.ok) {
        entry = { ok: true, fit: fit.value, teamIds };
        maxIterations = Math.max(
          maxIterations,
          fit.value.diagnostics.iterations,
        );
        maxGradient = Math.max(
          maxGradient ?? 0,
          fit.value.diagnostics.gradientMaxAbs,
        );
      } else {
        entry = { ok: false };
        fitFailures[fit.error] = (fitFailures[fit.error] ?? 0) + 1;
      }
      cache.set(info.key, entry);
    }
    if (!entry.ok) {
      skip('FIT_FAILED');
      continue;
    }
    const home = entry.teamIds.indexOf(target.homeTeamId);
    const away = entry.teamIds.indexOf(target.awayTeamId);
    const rates = expectedGoals(entry.fit, home, away);
    const matrix = poissonScoreMatrix(rates.home, rates.away);
    if (!matrix.ok) {
      skip(matrix.error);
      continue;
    }
    const probabilities = extractMarkets(matrix.value);
    const result = target.result;
    if (!result) {
      skip('NO_RESULT');
      continue;
    }
    const scores = scorePrediction(
      probabilities,
      result.homeGoals,
      result.awayGoals,
    );
    mr.push(scores.matchResult);
    ou.push(scores.overUnder25);
    bt.push(scores.btts);
    if (target.schedule.availabilityQuality === 'ESTIMATED') {
      estimatedInputs += 1;
    }
    predictions.push({
      matchId: target.matchId,
      scheduleVersionId: target.schedule.versionId,
      scopeKey: buildScopeKey({
        competition: dataset.competitionCode,
        horizon: horizonLabel(horizon),
        perimeter,
      }),
      decisionAt: decision.decisionAt,
      lockAt: decision.lockAt,
      probabilities,
    });
  }
  return {
    predictions,
    report: {
      horizonMinutes: horizon,
      principal: horizon === config.horizonsMinutes[0],
      predictions: predictions.length,
      skipped,
      fits: cache.size,
      fitFailures,
      matchResult: summarize(mr),
      overUnder25: summarize(ou),
      btts: summarize(bt),
      estimatedInputShare:
        predictions.length === 0 ? null : estimatedInputs / predictions.length,
      maxIterations,
      maxGradient,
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
  const configSha256 = deps.hasher.sha256(canonicalJson(fullConfig));
  const datasetSha256 = deps.hasher.sha256(
    canonicalJson(
      datasets.map((d) => ({
        competition: d.competitionCode,
        versions: d.versionEntries,
        artifacts: d.artifactSha256,
      })),
    ),
  );
  const manifestBody = {
    runKind: 'BACKTEST' as const,
    engineVersion: deps.engineVersion,
    modelVersion: POISSON_MODEL_VERSION,
    configSha256,
    datasetSha256,
    numberConvention: NUMBER_CONVENTION,
  };
  const manifestSha256 = deps.hasher.sha256(canonicalJson(manifestBody));
  const manifestId = await deps.store.saveManifest({
    ...manifestBody,
    manifestSha256,
    config: fullConfig,
    artifactIds: [...new Set(datasets.flatMap((d) => d.artifactIds))].sort(),
  });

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
