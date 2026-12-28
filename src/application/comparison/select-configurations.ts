import { EloConfig } from '../../domain/model/elo';
import { scoreMatchResult } from '../../domain/model/metrics';
import { ComparisonConfig } from './comparison-config';
import { GridLine, Selection } from './comparison-report';
import { DualTemporalVariant, variantKey } from './dual-temporal-model';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { ModelRunner, RowsByLeague } from './model-runs';
import { mean, meanGoalLogLoss, scoreRow } from './model-scores';

/** Validation loss by match, for one configuration at one horizon. */
type Losses = ReadonlyMap<string, number>;
/** Losses by horizon, one entry per configuration of a grid, in grid order. */
type GridLosses<C> = readonly {
  readonly config: C;
  readonly byHorizon: ReadonlyMap<number, Losses>;
}[];

export interface SelectionInput {
  readonly config: ComparisonConfig;
  /** Runner of the validation seasons only. */
  readonly runner: ModelRunner;
  readonly onProgress: (message: string) => void;
}

/**
 * Best configuration of each model per horizon, on the validation seasons. Criteria are computed
 * on the matches scored by EVERY configuration of the grid (constant validation perimeter), never
 * on configuration-dependent subsets.
 */
export function selectConfigurations(input: SelectionInput): Selection[] {
  const goal = goalLosses(input);
  const elo = eloLosses(input);
  const dual = dualTemporalLosses(input);
  return input.config.horizonsMinutes.map((h) => {
    const poissonGrid = gridLines(goal.poisson, h);
    const dixonColesGrid = gridLines(goal.dixonColes, h);
    const eloGrid = gridLines(elo.losses, h);
    const dualGrid = gridLines(dual, h);
    const bestFor = (prior: boolean) =>
      best(poissonGrid.filter((g) => g.config.promotedTeamPrior === prior))
        .criterion;
    return {
      horizonMinutes: h,
      poisson: { config: best(poissonGrid).config, grid: poissonGrid },
      dixonColes: { config: best(dixonColesGrid).config, grid: dixonColesGrid },
      elo: { config: best(eloGrid).config, grid: eloGrid },
      dualTemporal: {
        config: best(dualGrid).config,
        grid: dualGrid,
        validationPerimeter: dualGrid[0].count,
      },
      promotedPriorAblation: {
        bestWithout: bestFor(false),
        bestWith: bestFor(true),
      },
      validationPerimeter: {
        goal: poissonGrid[0].count,
        elo: eloGrid[0].count,
      },
      eloGridCalibrationSkips: elo.calibrationSkips,
    };
  });
}

function goalLosses({ config, runner, onProgress }: SelectionInput): {
  poisson: GridLosses<GoalModelConfig>;
  dixonColes: GridLosses<GoalModelConfig>;
} {
  const { halfLifeDays, regularization, promotedTeamPrior } = config.goalGrid;
  const configs = halfLifeDays.flatMap((h) =>
    regularization.flatMap((nu) =>
      promotedTeamPrior.map((prior): GoalModelConfig => ({
        halfLifeDays: h,
        nu,
        promotedTeamPrior: prior,
      })),
    ),
  );
  const losses = configs.map((c, i) => {
    onProgress(`validation goal grid ${i + 1}/${configs.length}`);
    const { runs } = runner.goal(c);
    // A match enters the goal perimeter only when both Poisson and Dixon-Coles exist.
    const lossesOf = (model: 'poisson' | 'dixonColes') =>
      lossesByHorizon(config, runs, (row) =>
        row.minEffectiveMatches < config.minimumEffectiveSampleSize ||
        !row.dixonColes
          ? null
          : meanGoalLogLoss(
              scoreRow(row[model]!, row.homeGoals, row.awayGoals),
            ),
      );
    return {
      poisson: { config: c, byHorizon: lossesOf('poisson') },
      dixonColes: { config: c, byHorizon: lossesOf('dixonColes') },
    };
  });
  return {
    poisson: losses.map((l) => l.poisson),
    dixonColes: losses.map((l) => l.dixonColes),
  };
}

function eloLosses({ config, runner, onProgress }: SelectionInput): {
  losses: GridLosses<EloConfig>;
  calibrationSkips: number;
} {
  const { initialRating, kFactors, homeAdvantages, seasonRegression } =
    config.eloGrid;
  const configs = kFactors.flatMap((k) =>
    homeAdvantages.flatMap((homeAdvantage) =>
      seasonRegression.map((regression): EloConfig => ({
        initialRating,
        k,
        homeAdvantage,
        seasonRegression: regression,
      })),
    ),
  );
  let calibrationSkips = 0;
  const losses = configs.map((c, i) => {
    onProgress(`validation Elo grid ${i + 1}/${configs.length}`);
    const { runs, skipped } = runner.elo(c);
    for (const byHorizon of skipped.values())
      for (const reasons of byHorizon.values())
        for (const [reason, n] of Object.entries(reasons))
          if (reason.startsWith('ELO_CALIBRATION_')) calibrationSkips += n;
    return {
      config: c,
      byHorizon: lossesByHorizon(
        config,
        runs,
        (row) =>
          scoreMatchResult(row.probabilities, row.homeGoals, row.awayGoals)
            .logLoss,
      ),
    };
  });
  return { losses, calibrationSkips };
}

function dualTemporalLosses({
  config,
  runner,
  onProgress,
}: SelectionInput): GridLosses<DualTemporalVariant> {
  const variants = config.dualTemporalGrid.shortHalfLifeDays.flatMap((s) =>
    config.dualTemporalGrid.eta.map((eta): DualTemporalVariant => ({
      shortHalfLifeDays: s,
      eta,
    })),
  );
  onProgress(`validation dual time-scale grid (${variants.length} variants)`);
  const { runs } = runner.dualTemporal(variants);
  return variants.map((v) => ({
    config: v,
    byHorizon: lossesByHorizon(config, runs, (row) =>
      row.minEffectiveMatches < config.minimumEffectiveSampleSize
        ? null
        : meanGoalLogLoss(
            scoreRow(
              row.variants.get(variantKey(v))!,
              row.homeGoals,
              row.awayGoals,
            ),
          ),
    ),
  }));
}

/** Losses keyed by competition and match; a null loss leaves the match out. */
function lossesByHorizon<R extends { readonly matchId: string }>(
  config: ComparisonConfig,
  runs: RowsByLeague<R>,
  lossOf: (row: R) => number | null,
): Map<number, Losses> {
  return new Map(
    config.horizonsMinutes.map((h) => {
      const losses = new Map<string, number>();
      for (const [code, rowsByHorizon] of runs)
        for (const row of rowsByHorizon.get(h) ?? []) {
          const loss = lossOf(row);
          if (loss !== null) losses.set(`${code}|${row.matchId}`, loss);
        }
      return [h, losses];
    }),
  );
}

function gridLines<C extends GridLine['config']>(
  grid: GridLosses<C>,
  horizonMinutes: number,
): (GridLine & { readonly config: C })[] {
  const losses = grid.map((g) => g.byHorizon.get(horizonMinutes)!);
  const perimeter = intersectKeys(losses);
  return grid.map((g, i) => ({
    config: g.config,
    criterion: mean(perimeter.map((k) => losses[i].get(k)!)),
    count: perimeter.length,
  }));
}

const best = <T extends GridLine>(grid: readonly T[]): T =>
  [...grid].sort(
    (a, b) => (a.criterion ?? Infinity) - (b.criterion ?? Infinity),
  )[0];

/** Keys present in every map, sorted (deterministic perimeter). */
function intersectKeys(maps: readonly Losses[]): string[] {
  if (maps.length === 0) return [];
  const [first, ...rest] = maps;
  return [...first.keys()].filter((k) => rest.every((m) => m.has(k))).sort();
}
