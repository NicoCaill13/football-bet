import { assertForecastable } from '../../domain/competition/competition-catalog';
import { MARGIN_REMOVAL_VERSION } from '../../domain/market/margin-removal';
import { DUAL_TEMPORAL_VERSION } from '../../domain/model/dual-temporal';
import {
  buildLeagueTimeline,
  decisionFor,
} from '../../domain/model/information-set';
import { canonicalJson } from '../../domain/shared/canonical-json';
import { datasetFingerprint } from '../manifests/manifest-builder';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource } from '../ports/league-data-source';
import { MarketDataSource } from '../ports/market-data-source';
import { PredictionModel, PredictionStore } from '../ports/prediction-store';
import { ARCHIVED_MODELS, archiveComparison } from './archive-comparison';
import {
  compareHorizon,
  HorizonOutcome,
  RecordsByModel,
} from './compare-horizon';
import {
  COMPARISON_MODE,
  COMPARISON_VERSION,
  ComparisonConfig,
  DEFAULT_COMPARISON_CONFIG,
} from './comparison-config';
import { ComparisonReport, RhoTraceLine } from './comparison-report';
import { cachedRunner, createModelRunner, LeagueContext } from './model-runs';
import { selectConfigurations } from './select-configurations';

/**
 * Champion / Challenger comparison at constant perimeter. Hyperparameters are common to the five
 * leagues (strengths are still fitted per league) and selected per horizon on the validation
 * seasons only; every reported metric is on the test seasons. Market references are descriptive
 * (provider-grouped, never timestamped) and compared on their own match subsets, one series at a
 * time: no substitution between operators or phases. CLV stays null.
 */
export async function compareModels(deps: {
  readonly source: LeagueDataSource;
  readonly markets: MarketDataSource;
  readonly store: PredictionStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config?: ComparisonConfig;
  readonly persist?: boolean;
  /** Families to persist when persist is on (default: all); manifests are reported for all. */
  readonly persistModels?: readonly PredictionModel[];
  readonly onProgress?: (message: string) => void;
}): Promise<{ report: ComparisonReport; rhoTraces: RhoTraceLine[] }> {
  const config = deps.config ?? DEFAULT_COMPARISON_CONFIG;
  assertForecastable(config.competitions);
  const onProgress = deps.onProgress ?? (() => undefined);
  const leagues = await loadLeagues(deps, config);
  const datasets = [...leagues.values()].map((l) => l.dataset);
  const runnerOf = (seasons: readonly string[]) =>
    createModelRunner(leagues, config, new Set(seasons));

  const selections = selectConfigurations({
    config,
    runner: runnerOf(config.validationSeasons),
    onProgress,
  });
  const evaluationRunner = cachedRunner(
    runnerOf([...config.validationSeasons, ...config.testSeasons]),
    onProgress,
  );
  const outcomes = selections.map((selection) =>
    compareHorizon({
      config,
      selection,
      runner: evaluationRunner,
      quotesOf: ({ code, id }) => leagues.get(code)!.quotes.get(id) ?? [],
    }),
  );
  const archive = await archiveComparison({
    ...deps,
    config,
    datasets,
    selections,
    records: mergeRecords(outcomes),
    persistModels:
      deps.persist === false ? [] : (deps.persistModels ?? ARCHIVED_MODELS),
  });
  return {
    report: {
      version: COMPARISON_VERSION,
      marginRemovalVersion: MARGIN_REMOVAL_VERSION,
      dualTemporalVersion: DUAL_TEMPORAL_VERSION,
      engineVersion: deps.engineVersion,
      datasetSha256: datasetFingerprint(datasets, deps.hasher),
      configSha256: deps.hasher.sha256(canonicalJson(config)),
      strictPerimeter: {
        admissible: strictlyAdmissible(leagues, config.primaryHorizonMinutes),
        note: 'OBSERVED results only: empty until results are collected in real time.',
      },
      selections,
      horizons: outcomes.map((o) => o.comparison),
      ...archive,
      notes: [
        'All metrics on test seasons only; hyperparameters selected per horizon on validation seasons.',
        'ESTIMATED_SIMULATION: estimated availability (kickoff + 150 min) and Europe/London kickoff assumption.',
        'Market references are provider-grouped, not timestamped: descriptive only. CLV is null.',
        'Dixon-Coles cannot change Over/Under 2.5 at fixed rates (tau preserves the low-score mass).',
        'DUAL_TEMPORAL: long scale = champion; eta = 0 is the champion itself. Off-season shrinkage toward the mean (squad turnover) is not implemented: no squad data.',
      ],
    },
    rhoTraces: outcomes.flatMap((o) => o.rhoTraces),
  };
}

async function loadLeagues(
  deps: {
    readonly source: LeagueDataSource;
    readonly markets: MarketDataSource;
  },
  config: ComparisonConfig,
): Promise<Map<string, LeagueContext>> {
  const leagues = new Map<string, LeagueContext>();
  for (const code of config.competitions) {
    const dataset = await deps.source.loadLeague(code);
    leagues.set(code, {
      dataset,
      timeline: buildLeagueTimeline(dataset.records, COMPARISON_MODE),
      quotes: await deps.markets.loadMarketQuotes(code),
    });
  }
  return leagues;
}

/** Matches that a strict, real-time perimeter would accept. */
const strictlyAdmissible = (
  leagues: ReadonlyMap<string, LeagueContext>,
  horizonMinutes: number,
): number =>
  [...leagues.values()]
    .flatMap((l) => l.dataset.records)
    .filter((r) => decisionFor(r, horizonMinutes, 'PROSPECTIVE').ok).length;

function mergeRecords(outcomes: readonly HorizonOutcome[]): RecordsByModel {
  const of = (model: PredictionModel) =>
    outcomes.flatMap((o) => o.records[model]);
  return {
    POISSON: of('POISSON'),
    DIXON_COLES: of('DIXON_COLES'),
    ELO: of('ELO'),
    CONSENSUS_INDEPENDENT: of('CONSENSUS_INDEPENDENT'),
    CONSENSUS_WITH_MARKET: of('CONSENSUS_WITH_MARKET'),
  };
}
