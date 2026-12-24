import {
  informationAt,
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  FitError,
  fitPoisson,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import {
  extractMarkets,
  MarketProbabilities,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { err, ok, Result } from '../../domain/shared/result';

export interface PoissonForecast {
  readonly markets: MarketProbabilities;
  /** min over the two teams of the effective number of weighted matches. */
  readonly minEffectiveMatches: number;
}

export type PoissonForecastError =
  | { readonly stage: 'FIT'; readonly error: FitError }
  | { readonly stage: 'TEAMS'; readonly error: 'TEAM_NOT_IN_FIT' }
  | { readonly stage: 'MATRIX'; readonly error: string };

export interface PoissonForecaster {
  forecast(
    target: LeagueMatchRecord,
    decisionAt: Instant,
  ): Result<PoissonForecast, PoissonForecastError>;
  /** Every distinct fit computed so far, successful or not. */
  fits(): readonly Result<PoissonFit, FitError>[];
}

/**
 * Poisson forecasts of one league. One fit per information set: two decisions that see the same
 * data share it.
 */
export function createPoissonForecaster(
  timeline: LeagueTimeline,
  settings: { readonly xiPerDay: number; readonly nu: number },
): PoissonForecaster {
  const cache = new Map<
    string,
    {
      readonly teamIds: readonly string[];
      readonly fit: Result<PoissonFit, FitError>;
    }
  >();
  return {
    fits: () => [...cache.values()].map((entry) => entry.fit),
    forecast(target, decisionAt) {
      const info = informationAt(timeline, target, decisionAt, settings);
      let entry = cache.get(info.key);
      if (!entry) {
        const { teamIds, problem } = info.build();
        entry = { teamIds, fit: fitPoisson(problem, DEFAULT_SOLVER_SETTINGS) };
        cache.set(info.key, entry);
      }
      const { teamIds, fit } = entry;
      if (!fit.ok) return err({ stage: 'FIT', error: fit.error });
      const home = teamIds.indexOf(target.homeTeamId);
      const away = teamIds.indexOf(target.awayTeamId);
      if (home < 0 || away < 0)
        return err({ stage: 'TEAMS', error: 'TEAM_NOT_IN_FIT' });
      const rates = expectedGoals(fit.value, home, away);
      const matrix = poissonScoreMatrix(rates.home, rates.away);
      if (!matrix.ok) return err({ stage: 'MATRIX', error: matrix.error });
      const neff = fit.value.diagnostics.effectiveMatches;
      return ok({
        markets: extractMarkets(matrix.value),
        minEffectiveMatches: Math.min(neff[home], neff[away]),
      });
    },
  };
}
