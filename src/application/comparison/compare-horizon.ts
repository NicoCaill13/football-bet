import { weekBlock } from '../../domain/evaluation/paired-comparison';
import { tally } from '../../domain/shared/tally';
import {
  horizonLabel,
  predictionRecorder,
} from '../forecast/prediction-records';
import { PredictionModel, PredictionRecord } from '../ports/prediction-store';
import { COMPARISON_MODE, ComparisonConfig } from './comparison-config';
import {
  HorizonComparison,
  RhoTraceLine,
  Selection,
} from './comparison-report';
import {
  CONSENSUS_MARKET_SERIES,
  ConsensusRow,
  evaluateConsensus,
} from './consensus-evaluation';
import { GoalRow } from './goal-models';
import {
  compareWithMarket,
  MarketSeries,
  QuotesOf,
  seriesReference,
} from './market-reference';
import { GoalRun, ModelRunner } from './model-runs';
import {
  mean,
  meanGoalLogLoss,
  scoreRow,
  summarizeScored,
} from './model-scores';
import {
  buildTestPerimeter,
  comparePairs,
  IndexedRuns,
  indexRuns,
  PerimeterMatch,
  RowIndex,
  SelectedRuns,
  summarizeModels,
} from './test-perimeter';

export type RecordsByModel = Record<PredictionModel, PredictionRecord[]>;

export interface HorizonOutcome {
  readonly comparison: HorizonComparison;
  readonly rhoTraces: readonly RhoTraceLine[];
  /** Predictions to archive (validation + test seasons), independent of the test perimeter. */
  readonly records: RecordsByModel;
}

/** Compares the selected configurations at one horizon, on the test seasons. */
export function compareHorizon(input: {
  readonly config: ComparisonConfig;
  readonly selection: Selection;
  /** Runner of the validation and test seasons. */
  readonly runner: ModelRunner;
  readonly quotesOf: QuotesOf;
}): HorizonOutcome {
  const { config, selection, quotesOf } = input;
  const h = selection.horizonMinutes;
  const testSeasons = new Set(config.testSeasons);
  const runs = runSelected(input.runner, config, selection);
  const rows = indexRuns(runs, h);
  const perimeter = buildTestPerimeter({
    rows,
    selection,
    testSeasons,
    minimumEffectiveSampleSize: config.minimumEffectiveSampleSize,
  });
  const consensus = evaluateConsensus(consensusRows(rows, config, quotesOf));
  const rho = [...rows.dixonColes.values()].filter(
    ({ row }) => testSeasons.has(row.seasonLabel) && row.rho,
  );
  return {
    rhoTraces: rho.map(({ code, row }) => ({
      matchId: row.matchId,
      competition: code,
      horizonMinutes: h,
      estimatedRho: row.rho!.estimatedRho,
      effectiveRho: row.rho!.effectiveRho,
      rhoWasClamped: row.rho!.rhoWasClamped,
      status: row.rho!.status,
    })),
    records: recordsToArchive(rows, consensus.predictions, h),
    comparison: {
      horizonMinutes: h,
      principal: h === config.primaryHorizonMinutes,
      perimeter: perimeter.length,
      eloSkipped: Object.fromEntries(
        [...runs.elo.skipped].map(([code, byH]) => [code, byH.get(h) ?? {}]),
      ),
      dualTemporalSkipped: runs.dualTemporal.skipped,
      byCompetition: Object.fromEntries(
        config.competitions.map((code) => [
          code,
          summarizeModels(perimeter.filter((m) => m.code === code)),
        ]),
      ),
      overall: summarizeModels(perimeter),
      paired: comparePairs(perimeter),
      market: compareWithMarket(perimeter, quotesOf),
      consensus: consensus.report,
      effectiveSampleSize: effectiveSampleSize(
        rows.poisson,
        testSeasons,
        config.effectiveSampleSizeReport,
      ),
      promotedPriorAblationTest: promotedPriorAblation(
        perimeter,
        rows.flippedPrior,
        selection,
        config.minimumEffectiveSampleSize,
      ),
      rho: rhoDiagnostics(
        runs.dixonColes,
        rho.map(({ row }) => row.rho!),
      ),
    },
  };
}

function runSelected(
  runner: ModelRunner,
  config: ComparisonConfig,
  selection: Selection,
): SelectedRuns {
  const poisson = selection.poisson.config;
  return {
    champion: runner.goal(config.champion),
    poisson: runner.goal(poisson),
    dixonColes: runner.goal(selection.dixonColes.config),
    flippedPrior: runner.goal({
      ...poisson,
      promotedTeamPrior: !poisson.promotedTeamPrior,
    }),
    elo: runner.elo(selection.elo.config),
    dualTemporal: runner.dualTemporal([selection.dualTemporal.config]),
  };
}

function recordsToArchive(
  rows: IndexedRuns,
  consensus: ReturnType<typeof evaluateConsensus>['predictions'],
  horizonMinutes: number,
): RecordsByModel {
  const record = predictionRecorder(
    horizonLabel(horizonMinutes),
    COMPARISON_MODE,
  );
  const goalRows = [...rows.poisson.values()];
  const consensusRecords = (kind: 'independent' | 'consensus') =>
    [...consensus].flatMap(([id, c]) => {
      const { code, row } = rows.poisson.get(id)!;
      const probabilities = c[kind];
      return probabilities ? [record(row, code, probabilities)] : [];
    });
  return {
    POISSON: goalRows.map(({ code, row }) => record(row, code, row.poisson)),
    DIXON_COLES: [...rows.dixonColes.values()].flatMap(({ code, row }) =>
      row.dixonColes ? [record(row, code, row.dixonColes)] : [],
    ),
    ELO: [...rows.elo.values()].map(({ code, row }) =>
      record(row, code, row.probabilities),
    ),
    CONSENSUS_INDEPENDENT: consensusRecords('independent'),
    CONSENSUS_WITH_MARKET: consensusRecords('consensus'),
  };
}

/** Validation + test seasons, every model valid and gated like the perimeter. */
function consensusRows(
  rows: IndexedRuns,
  config: ComparisonConfig,
  quotesOf: QuotesOf,
): ConsensusRow[] {
  const minimum = config.minimumEffectiveSampleSize;
  const marketReference = (
    match: { readonly id: string; readonly code: string },
    market: MarketSeries['market'],
  ) => {
    const { operator, phase, marginMethod } = CONSENSUS_MARKET_SERIES;
    const ref = seriesReference(
      quotesOf(match),
      { operator, market, phase },
      marginMethod,
    );
    return ref.status === 'OK' ? ref.probabilities : null;
  };
  const out: ConsensusRow[] = [];
  for (const [id, { code, row }] of rows.poisson) {
    const dixonColes = rows.dixonColes.get(id)?.row;
    const elo = rows.elo.get(id)?.row;
    const split = config.validationSeasons.includes(row.seasonLabel)
      ? 'VALIDATION'
      : config.testSeasons.includes(row.seasonLabel)
        ? 'TEST'
        : null;
    if (!split || !dixonColes?.dixonColes || !elo) continue;
    if (row.minEffectiveMatches < minimum) continue;
    if (dixonColes.minEffectiveMatches < minimum) continue;
    out.push({
      id,
      competition: code,
      split,
      block: weekBlock(row.kickoffAt),
      homeGoals: row.homeGoals,
      awayGoals: row.awayGoals,
      poisson: row.poisson,
      dixonColes: dixonColes.dixonColes,
      elo: elo.probabilities,
      marketMatchResult: marketReference({ id, code }, 'MATCH_RESULT'),
      marketOverUnder25: marketReference({ id, code }, 'OVER_UNDER_2_5'),
    });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Sample size trade-off: selected Poisson, test seasons, all admissible rows. */
function effectiveSampleSize(
  poisson: RowIndex<GoalRow>,
  testSeasons: ReadonlySet<string>,
  thresholds: readonly number[],
): HorizonComparison['effectiveSampleSize'] {
  const tested = [...poisson.values()]
    .map(({ row }) => row)
    .filter((row) => testSeasons.has(row.seasonLabel));
  return thresholds.map((threshold) => {
    const kept = tested.filter((row) => row.minEffectiveMatches >= threshold);
    return {
      threshold,
      coverage: tested.length === 0 ? 0 : kept.length / tested.length,
      poisson: summarizeScored(
        kept.map((row) => scoreRow(row.poisson, row.homeGoals, row.awayGoals)),
        true,
      ),
    };
  });
}

/** Selected Poisson against the same model with the promoted-team prior switched. */
function promotedPriorAblation(
  perimeter: readonly PerimeterMatch[],
  flippedPrior: RowIndex<GoalRow>,
  selection: Selection,
  minimum: number,
): HorizonComparison['promotedPriorAblationTest'] {
  const both = perimeter.flatMap((match) => {
    const flipped = flippedPrior.get(match.id)?.row;
    return flipped && flipped.minEffectiveMatches >= minimum
      ? [{ match, flipped }]
      : [];
  });
  return {
    selectedPrior: selection.poisson.config.promotedTeamPrior,
    count: both.length,
    selected: mean(both.map((x) => meanGoalLogLoss(x.match.scores.POISSON))),
    flipped: mean(
      both.map(({ flipped: f }) =>
        meanGoalLogLoss(scoreRow(f.poisson, f.homeGoals, f.awayGoals)),
      ),
    ),
  };
}

/** Selected Dixon-Coles configuration: fits on every season, shares on the test seasons. */
function rhoDiagnostics(
  run: GoalRun,
  tested: readonly NonNullable<GoalRow['rho']>[],
): HorizonComparison['rho'] {
  const status: Record<string, number> = {};
  const failures: Record<string, number> = {};
  const estimates: number[] = [];
  let fits = 0;
  for (const d of run.diagnostics) {
    fits += d.fits;
    for (const [k, v] of Object.entries(d.rhoStatus)) tally(status, k, v);
    for (const [k, v] of Object.entries(d.rhoFailures)) tally(failures, k, v);
    for (const [k, v] of Object.entries(d.fitFailures))
      tally(failures, `FIT_${k}`, v);
    estimates.push(...d.estimatedRho);
  }
  estimates.sort((a, b) => a - b);
  const quantile = (p: number) =>
    estimates.length === 0
      ? null
      : estimates[
          Math.min(estimates.length - 1, Math.floor(p * estimates.length))
        ];
  const share = (is: (rho: NonNullable<GoalRow['rho']>) => boolean) =>
    tested.length === 0 ? null : tested.filter(is).length / tested.length;
  return {
    fits,
    status,
    failures,
    clampedShare: share((rho) => rho.rhoWasClamped),
    atBoundShare: share((rho) => rho.atBound),
    estimatedRhoQuantiles: [0, 0.1, 0.5, 0.9, 1].map(quantile),
  };
}
