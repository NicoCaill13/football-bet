import {
  comparePaired,
  PairedComparison,
  weekBlock,
} from '../../domain/evaluation/paired-comparison';
import { Selection } from './comparison-report';
import { DualTemporalRow, variantKey } from './dual-temporal-model';
import { EloRow } from './elo-model';
import { GoalRow } from './goal-models';
import { DualTemporalRun, EloRun, GoalRun, RowsByLeague } from './model-runs';
import {
  ModelSummary,
  Scored,
  scoreRow,
  summarizeScored,
} from './model-scores';

export const COMPARED_MODELS = [
  'CHAMPION_POISSON',
  'POISSON',
  'DIXON_COLES',
  'ELO',
  'DUAL_TEMPORAL',
] as const;
export type ComparedModel = (typeof COMPARED_MODELS)[number];
export type ScoredMarket = 'matchResult' | 'overUnder25' | 'btts';

/** Evaluation runs (validation + test seasons) of the configurations selected at one horizon. */
export interface SelectedRuns {
  readonly champion: GoalRun;
  readonly poisson: GoalRun;
  readonly dixonColes: GoalRun;
  /** Selected Poisson with the promoted-team prior switched. */
  readonly flippedPrior: GoalRun;
  readonly elo: EloRun;
  readonly dualTemporal: DualTemporalRun;
}

export type RowIndex<R> = ReadonlyMap<
  string,
  { readonly code: string; readonly row: R }
>;

export interface IndexedRuns {
  readonly champion: RowIndex<GoalRow>;
  readonly poisson: RowIndex<GoalRow>;
  readonly dixonColes: RowIndex<GoalRow>;
  readonly flippedPrior: RowIndex<GoalRow>;
  readonly elo: RowIndex<EloRow>;
  readonly dualTemporal: RowIndex<DualTemporalRow>;
}

/** Rows of one horizon by match id. */
export function indexRuns(
  runs: SelectedRuns,
  horizonMinutes: number,
): IndexedRuns {
  const index = <R extends { readonly matchId: string }>(
    byLeague: RowsByLeague<R>,
  ): RowIndex<R> => {
    const rows = new Map<string, { code: string; row: R }>();
    for (const [code, byHorizon] of byLeague)
      for (const row of byHorizon.get(horizonMinutes) ?? [])
        rows.set(row.matchId, { code, row });
    return rows;
  };
  return {
    champion: index(runs.champion.runs),
    poisson: index(runs.poisson.runs),
    dixonColes: index(runs.dixonColes.runs),
    flippedPrior: index(runs.flippedPrior.runs),
    elo: index(runs.elo.runs),
    dualTemporal: index(runs.dualTemporal.runs),
  };
}

/** Test match predicted by every compared model, with the score of each. */
export interface PerimeterMatch {
  readonly id: string;
  readonly code: string;
  /** Bootstrap block of the paired comparisons. */
  readonly block: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
  readonly scores: Readonly<Record<ComparedModel, Scored>>;
}

/** Constant perimeter on the test seasons, in match id order. */
export function buildTestPerimeter(input: {
  readonly rows: IndexedRuns;
  readonly selection: Selection;
  readonly testSeasons: ReadonlySet<string>;
  readonly minimumEffectiveSampleSize: number;
}): PerimeterMatch[] {
  const { rows, testSeasons } = input;
  const dualKey = variantKey(input.selection.dualTemporal.config);
  const enough = (row: { readonly minEffectiveMatches: number }) =>
    row.minEffectiveMatches >= input.minimumEffectiveSampleSize;
  const perimeter: PerimeterMatch[] = [];
  for (const [id, { code, row: poisson }] of rows.poisson) {
    const champion = rows.champion.get(id)?.row;
    const dixonColes = rows.dixonColes.get(id)?.row;
    const elo = rows.elo.get(id)?.row;
    const dual = rows.dualTemporal.get(id)?.row;
    if (!testSeasons.has(poisson.seasonLabel) || !enough(poisson)) continue;
    if (!champion || !enough(champion)) continue;
    if (!dixonColes?.dixonColes || !enough(dixonColes)) continue;
    if (!elo || !dual || !enough(dual)) continue;
    const { homeGoals, awayGoals } = poisson;
    const score = (p: Parameters<typeof scoreRow>[0]) =>
      scoreRow(p, homeGoals, awayGoals);
    perimeter.push({
      id,
      code,
      block: weekBlock(poisson.kickoffAt),
      homeGoals,
      awayGoals,
      scores: {
        CHAMPION_POISSON: score(champion.poisson),
        POISSON: score(poisson.poisson),
        DIXON_COLES: score(dixonColes.dixonColes),
        ELO: score(elo.probabilities),
        DUAL_TEMPORAL: score(dual.variants.get(dualKey)!),
      },
    });
  }
  return perimeter.sort((a, b) => (a.id < b.id ? -1 : 1));
}

export function summarizeModels(
  matches: readonly PerimeterMatch[],
): Record<string, ModelSummary> {
  return Object.fromEntries(
    COMPARED_MODELS.map((m) => [
      m,
      summarizeScored(
        matches.map((x) => x.scores[m]),
        m !== 'ELO',
      ),
    ]),
  );
}

const MARKET_LABELS: Readonly<Record<ScoredMarket, string>> = {
  matchResult: '1X2',
  overUnder25: 'OU25',
  btts: 'BTTS',
};
const ALL_MARKETS: readonly ScoredMarket[] = [
  'matchResult',
  'overUnder25',
  'btts',
];
const PAIRS: readonly (readonly [
  ComparedModel,
  ComparedModel,
  readonly ScoredMarket[],
])[] = [
  ['POISSON', 'CHAMPION_POISSON', ALL_MARKETS],
  ['DIXON_COLES', 'POISSON', ALL_MARKETS],
  ['ELO', 'POISSON', ['matchResult']],
  ['ELO', 'DIXON_COLES', ['matchResult']],
  ['DUAL_TEMPORAL', 'CHAMPION_POISSON', ALL_MARKETS],
];

/** Paired loss differences (first model minus second) on the whole perimeter. */
export function comparePairs(
  matches: readonly PerimeterMatch[],
): Record<string, PairedComparison> {
  return Object.fromEntries(
    PAIRS.flatMap(([a, b, markets]) =>
      markets.map((market) => [
        `${a}-${b}/${MARKET_LABELS[market]}`,
        comparePaired(
          matches.map((x) => ({
            block: x.block,
            lossA: x.scores[a][market]!.logLoss,
            lossB: x.scores[b][market]!.logLoss,
          })),
        ),
      ]),
    ),
  );
}
