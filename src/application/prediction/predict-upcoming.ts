import { assertForecastable } from '../../domain/competition/competition-catalog';
import { buildScopeKey } from '../../domain/identity/identity-resolution';
import {
  buildLeagueTimeline,
  informationAt,
  LeagueMatchRecord,
  upcomingDecision,
} from '../../domain/model/information-set';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  fitPoisson,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import {
  extractMarkets,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';
import {
  DEFAULT_MAX_TASK_DELAY_MINUTES,
  PublicationPolicy,
} from '../../domain/temporal/publication';
import { POISSON_MODEL_VERSION } from '../backtest/run-poisson-backtest';
import { buildManifest } from '../manifests/manifest-builder';
import {
  BacktestDataSource,
  Hasher,
  PredictionStore,
} from '../ports/backtest-store';
import { PublicationStore } from '../ports/publication-store';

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
    competitions: ['L1', 'LL', 'PL', 'SA', 'BUN'],
    windowDays: 8,
    availabilityMode: 'PRODUCTION',
    model: { halfLifeDays: 365, xiPerDay: 0.0019, nu: 0.01 },
    minimumEffectiveSampleSize: 8,
    policy: {
      lockBeforeKickoffMinutes: 5,
      maxTaskDelayMinutes: DEFAULT_MAX_TASK_DELAY_MINUTES,
    },
  });

export interface CompetitionRun {
  readonly competitionCode: string;
  /** Matches with a latest schedule kicking off in the window. */
  readonly inWindow: number;
  readonly published: number;
  readonly alreadyPublished: number;
  /** Reasons a match in the window got no new prediction (domain, fit or publication). */
  readonly skipped: Readonly<Record<string, number>>;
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
    const skipped: Record<string, number> = {};
    const skip = (reason: string) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
    };
    const timeline = buildLeagueTimeline(
      dataset.records,
      config.availabilityMode,
    );
    const fits = new Map<string, FitEntry>();
    let inWindow = 0;
    let published = 0;
    let alreadyPublished = 0;
    const inWindowTargets = dataset.records
      .filter((r) => {
        const k = r.schedule.scheduledKickoffAt;
        return decisionAt < k && k <= windowEndAt;
      })
      .sort(byKickoff);
    for (const target of inWindowTargets) {
      inWindow++;
      if (done.has(`${target.matchId}|${target.schedule.versionId}`)) {
        alreadyPublished++;
        continue;
      }
      const decision = upcomingDecision(
        target,
        decisionAt,
        windowEndAt,
        config.availabilityMode,
      );
      if (!decision.ok) {
        skip(decision.reason);
        continue;
      }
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
      if (!entry.ok) {
        skip(`FIT_FAILED:${entry.error}`);
        continue;
      }
      const home = entry.teamIds.indexOf(target.homeTeamId);
      const away = entry.teamIds.indexOf(target.awayTeamId);
      const neff = entry.fit.diagnostics.effectiveMatches;
      if (
        Math.min(neff[home], neff[away]) < config.minimumEffectiveSampleSize
      ) {
        skip('INSUFFICIENT_EFFECTIVE_SAMPLE');
        continue;
      }
      const rates = expectedGoals(entry.fit, home, away);
      const matrix = poissonScoreMatrix(rates.home, rates.away);
      if (!matrix.ok) {
        skip(`MATRIX_${matrix.error}`);
        continue;
      }
      const result = await deps.publications.publish(
        {
          manifestId,
          matchId: target.matchId,
          scheduleVersionId: target.schedule.versionId,
          model: 'POISSON',
          scopeKey: buildScopeKey({
            competition: dataset.competitionCode,
            perimeter: 'PRODUCTION',
          }),
          decisionAt,
          probabilities: extractMarkets(matrix.value),
        },
        config.policy,
      );
      if (result.ok) published++;
      else if (result.error === 'ALREADY_PUBLISHED') alreadyPublished++;
      else skip(`PUBLICATION_${result.error}`);
    }
    competitions.push({
      competitionCode: dataset.competitionCode,
      inWindow,
      published,
      alreadyPublished,
      skipped,
    });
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

function byKickoff(a: LeagueMatchRecord, b: LeagueMatchRecord): number {
  return (
    a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
    (a.matchId < b.matchId ? -1 : 1)
  );
}
