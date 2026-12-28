import {
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import { tally } from '../../domain/shared/tally';
import { EvaluatedMatch, evaluateSeasons } from '../forecast/evaluated-rows';
import {
  createGoalForecaster,
  GoalForecast,
  GoalModelConfig,
} from '../forecast/goal-forecaster';

export type GoalRow = EvaluatedMatch & GoalForecast;

export interface GoalRunDiagnostics {
  readonly fits: number;
  readonly fitFailures: Readonly<Record<string, number>>;
  readonly rhoStatus: Readonly<Record<string, number>>;
  readonly rhoFailures: Readonly<Record<string, number>>;
  readonly estimatedRho: readonly number[];
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * Goal models of one league over several horizons, sharing the fits across horizons. Only targets
 * of the requested seasons are predicted.
 */
export function runGoalModels(input: {
  readonly timeline: LeagueTimeline;
  readonly records: readonly LeagueMatchRecord[];
  readonly config: GoalModelConfig;
  readonly horizonsMinutes: readonly number[];
  readonly seasons: ReadonlySet<string>;
  /** Temporal bootstrap multiplicities, see createGoalForecaster. */
  readonly multiplicity?: (record: LeagueMatchRecord) => number;
}): { rows: Map<number, GoalRow[]>; diagnostics: GoalRunDiagnostics } {
  const forecaster = createGoalForecaster(
    input.timeline,
    input.config,
    input.multiplicity,
  );
  const skipped: Record<string, number> = {};
  const rows = evaluateSeasons({
    records: input.records,
    seasons: input.seasons,
    horizonsMinutes: input.horizonsMinutes,
    mode: input.timeline.mode,
    onSkip: (reason) => tally(skipped, reason),
    forecast: (target, decisionAt) => forecaster.forecast(target, decisionAt),
  });
  const fits = forecaster.fits();
  const fitFailures: Record<string, number> = {};
  const rhoStatus: Record<string, number> = {};
  const rhoFailures: Record<string, number> = {};
  const estimatedRho: number[] = [];
  for (const { fitError, rho } of fits) {
    if (fitError) {
      tally(fitFailures, fitError);
    } else if (rho) {
      tally(rhoStatus, rho.status);
      estimatedRho.push(rho.rho);
    } else {
      tally(rhoFailures, 'NOT_CONVERGED');
    }
  }
  return {
    rows,
    diagnostics: {
      fits: fits.length,
      fitFailures,
      rhoStatus,
      rhoFailures,
      estimatedRho,
      skipped,
    },
  };
}
