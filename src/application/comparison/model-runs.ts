import { EloConfig } from '../../domain/model/elo';
import { LeagueTimeline } from '../../domain/model/information-set';
import { LeagueDataset } from '../ports/league-data-source';
import { MarketQuote } from '../ports/market-data-source';
import { ComparisonConfig } from './comparison-config';
import {
  DualTemporalRow,
  DualTemporalVariant,
  runDualTemporal,
  variantKey,
} from './dual-temporal-model';
import { EloRow, EloSkips, runElo } from './elo-model';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { GoalRow, GoalRunDiagnostics, runGoalModels } from './goal-models';

export interface LeagueContext {
  readonly dataset: LeagueDataset;
  readonly timeline: LeagueTimeline;
  readonly quotes: ReadonlyMap<string, readonly MarketQuote[]>;
}

/** competition -> horizon -> rows */
export type RowsByLeague<R> = ReadonlyMap<string, ReadonlyMap<number, R[]>>;

export interface GoalRun {
  readonly runs: RowsByLeague<GoalRow>;
  readonly diagnostics: readonly GoalRunDiagnostics[];
}

export interface EloRun {
  readonly runs: RowsByLeague<EloRow>;
  readonly skipped: ReadonlyMap<string, EloSkips>;
}

export interface DualTemporalRun {
  readonly runs: RowsByLeague<DualTemporalRow>;
  readonly skipped: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export const goalKey = (c: GoalModelConfig): string =>
  `${c.halfLifeDays}|${c.nu}|${c.promotedTeamPrior}|${c.xiPerDay ?? ''}`;
export const eloKey = (c: EloConfig): string =>
  `${c.k}|${c.homeAdvantage}|${c.seasonRegression}`;

export interface ModelRunner {
  goal(config: GoalModelConfig): GoalRun;
  elo(config: EloConfig): EloRun;
  dualTemporal(variants: readonly DualTemporalVariant[]): DualTemporalRun;
}

/** Runs one model configuration on every league, for a fixed set of seasons. */
export function createModelRunner(
  leagues: ReadonlyMap<string, LeagueContext>,
  config: ComparisonConfig,
  seasons: ReadonlySet<string>,
): ModelRunner {
  const forEachLeague = <R>(
    run: (input: {
      readonly timeline: LeagueTimeline;
      readonly records: LeagueDataset['records'];
      readonly horizonsMinutes: readonly number[];
      readonly seasons: ReadonlySet<string>;
    }) => R,
  ): [string, R][] =>
    [...leagues].map(([code, { timeline, dataset }]) => [
      code,
      run({
        timeline,
        records: dataset.records,
        horizonsMinutes: config.horizonsMinutes,
        seasons,
      }),
    ]);
  return {
    goal(goalConfig) {
      const byLeague = forEachLeague((input) =>
        runGoalModels({ ...input, config: goalConfig }),
      );
      return {
        runs: new Map(byLeague.map(([code, r]) => [code, r.rows])),
        diagnostics: byLeague.map(([, r]) => r.diagnostics),
      };
    },
    elo(eloConfig) {
      const byLeague = forEachLeague((input) =>
        runElo({ ...input, config: eloConfig }),
      );
      return {
        runs: new Map(byLeague.map(([code, r]) => [code, r.rows])),
        skipped: new Map(byLeague.map(([code, r]) => [code, r.skipped])),
      };
    },
    dualTemporal(variants) {
      const byLeague = forEachLeague((input) =>
        runDualTemporal({ ...input, long: config.champion, variants }),
      );
      return {
        runs: new Map(byLeague.map(([code, r]) => [code, r.rows])),
        skipped: Object.fromEntries(
          byLeague.map(([code, r]) => [code, r.diagnostics.skipped]),
        ),
      };
    },
  };
}

/** Same runner, each configuration computed once. */
export function cachedRunner(
  runner: ModelRunner,
  onProgress: (message: string) => void,
): ModelRunner {
  const cached = <C, R>(
    label: string,
    keyOf: (config: C) => string,
    run: (config: C) => R,
  ) => {
    const cache = new Map<string, R>();
    return (config: C): R => {
      const key = keyOf(config);
      let result = cache.get(key);
      if (result === undefined) {
        onProgress(`evaluation ${label} run ${key}`);
        result = run(config);
        cache.set(key, result);
      }
      return result;
    };
  };
  return {
    goal: cached('goal', goalKey, runner.goal),
    elo: cached('Elo', eloKey, runner.elo),
    dualTemporal: cached(
      'dual time-scale',
      (variants) => variants.map(variantKey).join(','),
      runner.dualTemporal,
    ),
  };
}
