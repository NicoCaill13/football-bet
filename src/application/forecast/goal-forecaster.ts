import {
  estimateRho,
  applyDixonColes,
  RhoStatus,
} from '../../domain/model/dixon-coles';
import {
  informationAt,
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  fitPoisson,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import { promotedTeamPrior } from '../../domain/model/promoted-prior';
import {
  extractMarkets,
  MarketProbabilities,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';

export interface GoalModelConfig {
  readonly halfLifeDays: number;
  readonly nu: number;
  readonly promotedTeamPrior: boolean;
  /** Explicit decay rate; when absent, ln 2 / halfLifeDays. */
  readonly xiPerDay?: number;
}

export const xiOf = (c: GoalModelConfig): number =>
  c.xiPerDay ?? Math.LN2 / c.halfLifeDays;

export interface RhoTrace {
  readonly estimatedRho: number;
  readonly effectiveRho: number;
  readonly rhoWasClamped: boolean;
  readonly status: RhoStatus;
  readonly atBound: boolean;
}

export interface GoalForecast {
  /** min over the two teams of the effective number of weighted matches. */
  readonly minEffectiveMatches: number;
  readonly poisson: MarketProbabilities;
  /** null when the Dixon-Coles stage failed for this fit (reported, never replaced). */
  readonly dixonColes: MarketProbabilities | null;
  readonly rho: RhoTrace | null;
}

/** One fit of both stages, successful or not. */
export interface GoalFit {
  readonly fit: PoissonFit | null;
  readonly fitError: string | null;
  readonly teamIndex: ReadonlyMap<string, number>;
  readonly rho: {
    readonly rho: number;
    readonly status: RhoStatus;
    readonly atBound: boolean;
  } | null;
}

export interface GoalForecaster {
  /** The forecast, or the reason why there is none. */
  forecast(
    target: LeagueMatchRecord,
    decisionAt: Instant,
  ): GoalForecast | string;
  /** Every distinct fit computed so far, successful or not. */
  fits(): readonly GoalFit[];
}

/**
 * Poisson (stage A) and two-stage Dixon-Coles (stage B, w = 0) of one league, for one goal-model
 * configuration. Fits are cached by the exact information-set key (identical inputs, identical
 * fit). Backtests and production share this code.
 */
export function createGoalForecaster(
  timeline: LeagueTimeline,
  config: GoalModelConfig,
  /**
   * Temporal bootstrap: multiplicity of each admitted training record (its week drawn k times
   * multiplies its weight by k; k = 0 leaves it out). Default: 1 for every record.
   */
  multiplicity?: (record: LeagueMatchRecord) => number,
): GoalForecaster {
  const fitConfig = { xiPerDay: xiOf(config), nu: config.nu };
  const cache = new Map<string, GoalFit>();
  return {
    fits: () => [...cache.values()],
    forecast(target, decisionAt) {
      const info = informationAt(timeline, target, decisionAt, fitConfig);
      let entry = cache.get(info.key);
      if (!entry) {
        entry = fitEntry(
          resample(info.build(), multiplicity),
          target.seasonLabel,
          config,
        );
        cache.set(info.key, entry);
      }
      if (!entry.fit) return 'FIT_FAILED';
      const h = entry.teamIndex.get(target.homeTeamId);
      const a = entry.teamIndex.get(target.awayTeamId);
      if (h === undefined || a === undefined) return 'TEAM_NOT_IN_FIT';
      const rates = expectedGoals(entry.fit, h, a);
      const matrix = poissonScoreMatrix(rates.home, rates.away);
      if (!matrix.ok) return matrix.error;
      let dixonColes: MarketProbabilities | null = null;
      let rho: RhoTrace | null = null;
      if (entry.rho) {
        const dc = applyDixonColes(
          matrix.value,
          rates.home,
          rates.away,
          entry.rho.rho,
        );
        if (dc.ok) {
          dixonColes = extractMarkets(dc.value.matrix);
          rho = {
            estimatedRho: dc.value.estimatedRho,
            effectiveRho: dc.value.effectiveRho,
            rhoWasClamped: dc.value.rhoWasClamped,
            status: entry.rho.status,
            atBound: entry.rho.atBound,
          };
        }
      }
      const neff = entry.fit.diagnostics.effectiveMatches;
      return {
        minEffectiveMatches: Math.min(neff[h], neff[a]),
        poisson: extractMarkets(matrix.value),
        dixonColes,
        rho,
      };
    },
  };
}

type Built = ReturnType<ReturnType<typeof informationAt>['build']>;

/** Applies block multiplicities to the admitted matches; dates, order and decay are kept. */
function resample(
  built: Built,
  multiplicity: ((record: LeagueMatchRecord) => number) | undefined,
): Built {
  if (!multiplicity) return built;
  const admitted: LeagueMatchRecord[] = [];
  const matches: (typeof built.problem.matches)[number][] = [];
  built.admitted.forEach((r, i) => {
    const k = multiplicity(r);
    if (k <= 0) return;
    admitted.push(r);
    const m = built.problem.matches[i];
    matches.push({ ...m, weight: m.weight * k, copies: k });
  });
  return { ...built, admitted, problem: { ...built.problem, matches } };
}

function fitEntry(
  built: Built,
  targetSeason: string,
  config: GoalModelConfig,
): GoalFit {
  const teamIndex = new Map(built.teamIds.map((id, i) => [id, i]));
  let problem = built.problem;
  if (config.promotedTeamPrior) {
    const prior = promotedTeamPrior({
      schedules: built.knownSchedules,
      results: built.admitted.map((r) => ({
        seasonLabel: r.seasonLabel,
        homeTeamId: r.homeTeamId,
        awayTeamId: r.awayTeamId,
        homeGoals: r.result!.homeGoals,
        awayGoals: r.result!.awayGoals,
      })),
      targetSeason,
      teamIds: built.teamIds,
    });
    problem = {
      ...problem,
      priorAttack: prior.attack,
      priorDefence: prior.defence,
    };
  }
  const fit = fitPoisson(problem, DEFAULT_SOLVER_SETTINGS);
  if (!fit.ok) return { fit: null, fitError: fit.error, teamIndex, rho: null };
  const rhoInput = problem.matches.map((m) => {
    const rates = expectedGoals(fit.value, m.home, m.away);
    return {
      homeGoals: m.homeGoals,
      awayGoals: m.awayGoals,
      lambdaHome: rates.home,
      lambdaAway: rates.away,
      weight: m.weight,
    };
  });
  const rho = estimateRho(rhoInput);
  return {
    fit: fit.value,
    fitError: null,
    teamIndex,
    rho: rho.ok
      ? {
          rho: rho.value.rho,
          status: rho.value.status,
          atBound: rho.value.atBound,
        }
      : null,
  };
}
