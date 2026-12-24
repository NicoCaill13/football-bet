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
import { tally } from '../../domain/shared/tally';
import { EvaluatedMatch, evaluateSeasons } from '../forecast/evaluated-rows';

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

export interface GoalRow extends EvaluatedMatch {
  /** min over the two teams of the effective number of weighted matches. */
  readonly minEffectiveMatches: number;
  readonly poisson: MarketProbabilities;
  /** null when the Dixon-Coles stage failed for this fit (reported, never replaced). */
  readonly dixonColes: MarketProbabilities | null;
  readonly rho: RhoTrace | null;
}

export interface GoalRunDiagnostics {
  readonly fits: number;
  readonly fitFailures: Readonly<Record<string, number>>;
  readonly rhoStatus: Readonly<Record<string, number>>;
  readonly rhoFailures: Readonly<Record<string, number>>;
  readonly estimatedRho: readonly number[];
  readonly skipped: Readonly<Record<string, number>>;
}

interface CacheEntry {
  readonly fit: PoissonFit | null;
  readonly fitError: string | null;
  readonly teamIndex: ReadonlyMap<string, number>;
  readonly rho: {
    readonly rho: number;
    readonly status: RhoStatus;
    readonly atBound: boolean;
  } | null;
}

/**
 * Poisson (stage A) and two-stage Dixon-Coles (stage B, w = 0) for one league and one goal-model
 * configuration, over several horizons. Fits are cached by the exact information-set key, shared
 * across horizons (identical inputs, identical fit). Only targets of the requested seasons are
 * predicted.
 */
export function runGoalModels(input: {
  readonly timeline: LeagueTimeline;
  readonly records: readonly LeagueMatchRecord[];
  readonly config: GoalModelConfig;
  readonly horizonsMinutes: readonly number[];
  readonly seasons: ReadonlySet<string>;
  /**
   * Temporal bootstrap: multiplicity of each admitted training record (its week drawn k times
   * multiplies its weight by k; k = 0 leaves it out). Default: 1 for every record.
   */
  readonly multiplicity?: (record: LeagueMatchRecord) => number;
}): { rows: Map<number, GoalRow[]>; diagnostics: GoalRunDiagnostics } {
  const { timeline, config } = input;
  const fitConfig = { xiPerDay: xiOf(config), nu: config.nu };
  const cache = new Map<string, CacheEntry>();
  const fitFailures: Record<string, number> = {};
  const rhoStatus: Record<string, number> = {};
  const rhoFailures: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  const estimated: number[] = [];
  const rows = evaluateSeasons({
    records: input.records,
    seasons: input.seasons,
    horizonsMinutes: input.horizonsMinutes,
    mode: timeline.mode,
    onSkip: (reason) => tally(skipped, reason),
    forecast: (target, decisionAt) => {
      const info = informationAt(timeline, target, decisionAt, fitConfig);
      let entry = cache.get(info.key);
      if (!entry) {
        entry = fitEntry(
          resample(info.build(), input.multiplicity),
          target.seasonLabel,
          config,
        );
        cache.set(info.key, entry);
        if (entry.fitError) {
          tally(fitFailures, entry.fitError);
        } else if (entry.rho) {
          tally(rhoStatus, entry.rho.status);
          estimated.push(entry.rho.rho);
        } else {
          tally(rhoFailures, 'NOT_CONVERGED');
        }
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
  });
  return {
    rows,
    diagnostics: {
      fits: cache.size,
      fitFailures,
      rhoStatus,
      rhoFailures,
      estimatedRho: estimated,
      skipped,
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
  built: ReturnType<ReturnType<typeof informationAt>['build']>,
  targetSeason: string,
  config: GoalModelConfig,
): CacheEntry {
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
