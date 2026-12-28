import {
  applyCalibration,
  fitOutputCalibration,
  OUTPUT_CALIBRATION_VERSION,
} from '../../domain/consensus/output-calibration';
import {
  expectedCalibrationError,
  ReliabilityBin,
  reliabilityCurve,
} from '../../domain/consensus/reliability';
import {
  fitSimplexWeights,
  mixProbabilities,
  SIMPLEX_WEIGHTS_VERSION,
} from '../../domain/consensus/simplex-weights';
import {
  comparePaired,
  PairedComparison,
} from '../../domain/evaluation/paired-comparison';
import {
  isBttsYes,
  isOver25,
  MetricSummary,
  scoreBinary,
  scoreMatchResult,
  summarize,
} from '../../domain/model/metrics';
import { MarketProbabilities } from '../../domain/model/score-matrix';

export const CONSENSUS_VERSION = 'consensus-v1';

/** Market reference used inside the consensus: one long, homogeneous series, no substitution. */
export const CONSENSUS_MARKET_SERIES = {
  operator: 'BET365',
  phase: 'PRE_CLOSING',
  marginMethod: 'MULTIPLICATIVE',
} as const;

export type ConsensusMarket = 'MATCH_RESULT' | 'OVER_UNDER_2_5' | 'BTTS';
export type ConsensusKind = 'INDEPENDENT' | 'CONSENSUS';
type Source = 'POISSON' | 'DIXON_COLES' | 'ELO' | 'MARKET';

export interface ConsensusRow {
  readonly id: string;
  readonly competition: string;
  readonly split: 'VALIDATION' | 'TEST';
  readonly block: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
  readonly poisson: MarketProbabilities;
  readonly dixonColes: MarketProbabilities;
  readonly elo: {
    readonly homeWin: number;
    readonly draw: number;
    readonly awayWin: number;
  };
  /** Margin-free reference of the consensus series; null when the quote is missing or invalid. */
  readonly marketMatchResult: readonly number[] | null;
  readonly marketOverUnder25: readonly number[] | null;
}

const SOURCES: Record<ConsensusMarket, Record<ConsensusKind, Source[]>> = {
  // Elo gives 1X2 only (spec 9.1); no BTTS odds in the CSVs, so no BTTS consensus.
  MATCH_RESULT: {
    INDEPENDENT: ['POISSON', 'DIXON_COLES', 'ELO'],
    CONSENSUS: ['POISSON', 'DIXON_COLES', 'ELO', 'MARKET'],
  },
  OVER_UNDER_2_5: {
    INDEPENDENT: ['POISSON', 'DIXON_COLES'],
    CONSENSUS: ['POISSON', 'DIXON_COLES', 'MARKET'],
  },
  BTTS: { INDEPENDENT: ['POISSON', 'DIXON_COLES'], CONSENSUS: [] },
};

function vector(row: ConsensusRow, market: ConsensusMarket, source: Source) {
  if (market === 'MATCH_RESULT') {
    if (source === 'MARKET') return row.marketMatchResult;
    const p =
      source === 'POISSON'
        ? row.poisson
        : source === 'DIXON_COLES'
          ? row.dixonColes
          : row.elo;
    return [p.homeWin, p.draw, p.awayWin];
  }
  if (market === 'OVER_UNDER_2_5') {
    if (source === 'MARKET') return row.marketOverUnder25;
    if (source === 'ELO') return null;
    const p = source === 'POISSON' ? row.poisson : row.dixonColes;
    return [p.over25, p.under25];
  }
  if (source === 'MARKET' || source === 'ELO') return null;
  const p = source === 'POISSON' ? row.poisson : row.dixonColes;
  return [p.bttsYes, p.bttsNo];
}

function outcomeOf(row: ConsensusRow, market: ConsensusMarket): number {
  if (market === 'MATCH_RESULT')
    return row.homeGoals > row.awayGoals
      ? 0
      : row.homeGoals === row.awayGoals
        ? 1
        : 2;
  if (market === 'OVER_UNDER_2_5')
    return isOver25(row.homeGoals, row.awayGoals) ? 0 : 1;
  return isBttsYes(row.homeGoals, row.awayGoals) ? 0 : 1;
}

/** Same conventions as the rest of the engine: multiclass Brier for 1X2, binary otherwise. */
function score(
  p: readonly number[],
  row: ConsensusRow,
  market: ConsensusMarket,
) {
  if (market === 'MATCH_RESULT')
    return scoreMatchResult(
      { homeWin: p[0], draw: p[1], awayWin: p[2] },
      row.homeGoals,
      row.awayGoals,
    );
  return scoreBinary(p[0], p[1], outcomeOf(row, market) === 0);
}

export type ConsensusVariant =
  | 'POISSON'
  | 'MARKET'
  | 'INDEPENDENT'
  | 'INDEPENDENT_CALIBRATED'
  | 'CONSENSUS'
  | 'CONSENSUS_CALIBRATED';

export interface ConsensusFitReport {
  readonly kind: ConsensusKind;
  readonly sources: readonly string[];
  readonly validationCount: number;
  readonly weights: Readonly<Record<string, number>> | null;
  readonly calibration: readonly number[] | null;
  readonly error: string | null;
}

export interface ConsensusMarketReport {
  readonly market: ConsensusMarket;
  readonly fits: readonly ConsensusFitReport[];
  /** Test perimeter of the independent variants and of the market-dependent ones. */
  readonly testCount: {
    readonly independent: number;
    readonly withMarket: number;
  };
  /** Test metrics; market-dependent variants on the with-market subset only. */
  readonly overall: Readonly<Partial<Record<ConsensusVariant, MetricSummary>>>;
  readonly byCompetition: Readonly<
    Record<string, Readonly<Partial<Record<ConsensusVariant, MetricSummary>>>>
  >;
  /** Paired Log-Loss differences (variant - reference), weekly blocks. */
  readonly paired: Readonly<Record<string, PairedComparison>>;
  readonly expectedCalibrationError: Readonly<
    Partial<Record<ConsensusVariant, number | null>>
  >;
  readonly reliability: Readonly<
    Partial<Record<ConsensusVariant, readonly ReliabilityBin[]>>
  >;
}

export interface ConsensusReport {
  readonly version: string;
  readonly weightsVersion: string;
  readonly calibrationVersion: string;
  readonly marketSeries: typeof CONSENSUS_MARKET_SERIES;
  readonly markets: readonly ConsensusMarketReport[];
  readonly notes: readonly string[];
}

/** Final calibrated probabilities per match (test seasons), for archiving. */
export interface ConsensusPrediction {
  readonly independent: MarketProbabilities | null;
  /** 1X2 and O/U from the consensus; BTTS = independent (no market odds), declared. */
  readonly consensus: MarketProbabilities | null;
}

interface FittedPool {
  readonly sources: Source[];
  readonly weights: readonly number[];
  readonly calibration: readonly number[];
}

/** Market forecast of one variant on one test match, with its score. */
interface ScoredForecast {
  readonly p: readonly number[];
  readonly logLoss: number;
  readonly brier: number;
}

interface ScoredRow {
  readonly row: ConsensusRow;
  readonly variants: Partial<Record<ConsensusVariant, ScoredForecast>>;
}

type FittedPools = Partial<Record<ConsensusKind, FittedPool>>;

const VARIANTS: readonly ConsensusVariant[] = [
  'POISSON',
  'MARKET',
  'INDEPENDENT',
  'INDEPENDENT_CALIBRATED',
  'CONSENSUS',
  'CONSENSUS_CALIBRATED',
];

/**
 * Consensus with weights learned on the validation seasons only (spec 9, point 3) and output
 * calibration after mixing (spec 9.1), per market and per set of models, also on validation
 * only; all metrics on the test seasons. independentProbability excludes the market;
 * consensusProbability includes the Bet365 pre-closing reference. A missing model or quote means
 * SKIP for that kind, never a substitute.
 */
export function evaluateConsensus(rows: readonly ConsensusRow[]): {
  report: ConsensusReport;
  predictions: Map<string, ConsensusPrediction>;
} {
  const validation = rows.filter((r) => r.split === 'VALIDATION');
  const test = rows.filter((r) => r.split === 'TEST');
  const evaluate = (market: ConsensusMarket) => {
    const independent = fitPool(validation, market, 'INDEPENDENT');
    const consensus = fitPool(validation, market, 'CONSENSUS');
    const pools: FittedPools = {
      INDEPENDENT: independent.pool,
      CONSENSUS: consensus.pool,
    };
    const scored = test.map((row) => scoreVariants(row, market, pools));
    const fits = [independent.report, consensus.report];
    return { scored, report: marketReport(market, fits, scored) };
  };
  const matchResult = evaluate('MATCH_RESULT');
  const overUnder = evaluate('OVER_UNDER_2_5');
  const btts = evaluate('BTTS');
  const predictions = finalPredictions(
    matchResult.scored,
    overUnder.scored,
    btts.scored,
  );
  const markets = [matchResult.report, overUnder.report, btts.report];
  return {
    report: {
      version: CONSENSUS_VERSION,
      weightsVersion: SIMPLEX_WEIGHTS_VERSION,
      calibrationVersion: OUTPUT_CALIBRATION_VERSION,
      marketSeries: CONSENSUS_MARKET_SERIES,
      markets,
      notes: [
        'Weights and output calibration are both learned on the validation seasons (calibration on the mixed validation probabilities); metrics on test seasons only.',
        'BTTS: no market odds in the CSVs, so no BTTS consensus; the archived consensus BTTS is the independent calibrated BTTS (declared, validated variant).',
        'Market reference is provider-grouped and not timestamped (ESTIMATED_SIMULATION): consensus metrics are descriptive, not a STRICT result.',
      ],
    },
    predictions,
  };
}

/** Weights then output calibration of one set of sources, on the validation rows. */
function fitPool(
  validation: readonly ConsensusRow[],
  market: ConsensusMarket,
  kind: ConsensusKind,
): { readonly report: ConsensusFitReport; readonly pool?: FittedPool } {
  const sources = SOURCES[market][kind];
  const failed = (error: string, validationCount: number) => ({
    report: {
      kind,
      sources,
      validationCount,
      weights: null,
      calibration: null,
      error,
    },
  });
  if (sources.length === 0) return failed('NO_MARKET_ODDS', 0);
  const observations = validation.flatMap((row) => {
    const probabilities = sourceVectors(row, market, sources);
    return probabilities
      ? [{ probabilities, outcome: outcomeOf(row, market) }]
      : [];
  });
  const count = observations.length;
  const fitted = fitSimplexWeights(observations);
  if (!fitted.ok) return failed(`WEIGHTS_${fitted.error}`, count);
  const { weights } = fitted.value;
  const calibrated = fitOutputCalibration(
    observations.map((o) => ({
      probabilities: mixProbabilities(o.probabilities, weights),
      outcome: o.outcome,
    })),
  );
  if (!calibrated.ok) return failed(`CALIBRATION_${calibrated.error}`, count);
  const calibration = calibrated.value.parameters;
  return {
    pool: { sources, weights, calibration },
    report: {
      kind,
      sources,
      validationCount: count,
      weights: Object.fromEntries(sources.map((s, i) => [s, weights[i]])),
      calibration,
      error: null,
    },
  };
}

/** Probabilities of every source, or null as soon as one is missing. */
function sourceVectors(
  row: ConsensusRow,
  market: ConsensusMarket,
  sources: readonly Source[],
): number[][] | null {
  const vectors = sources.map((source) => vector(row, market, source));
  return vectors.some((v) => v === null) ? null : (vectors as number[][]);
}

/** Every variant available for one test match. */
function scoreVariants(
  row: ConsensusRow,
  market: ConsensusMarket,
  pools: FittedPools,
): ScoredRow {
  const variants: ScoredRow['variants'] = {};
  const add = (variant: ConsensusVariant, p: readonly number[]) => {
    variants[variant] = { p, ...score(p, row, market) };
  };
  add('POISSON', vector(row, market, 'POISSON')!);
  const quoted = vector(row, market, 'MARKET');
  if (quoted) add('MARKET', quoted);
  for (const kind of ['INDEPENDENT', 'CONSENSUS'] as const) {
    const pool = pools[kind];
    const probabilities = pool && sourceVectors(row, market, pool.sources);
    if (!pool || !probabilities) continue;
    const mixed = mixProbabilities(probabilities, pool.weights);
    add(kind, mixed);
    add(`${kind}_CALIBRATED`, applyCalibration(mixed, pool.calibration));
  }
  return { row, variants };
}

/** Test metrics of one market. Each kind has its own subset: one can SKIP without the other. */
function marketReport(
  market: ConsensusMarket,
  fits: readonly ConsensusFitReport[],
  scored: readonly ScoredRow[],
): ConsensusMarketReport {
  const isIndependent = ({ variants }: ScoredRow) =>
    variants.INDEPENDENT_CALIBRATED !== undefined;
  const isWithMarket = ({ variants }: ScoredRow) =>
    variants.CONSENSUS_CALIBRATED !== undefined &&
    variants.MARKET !== undefined;
  const subsetOf = (variant: ConsensusVariant, rows: readonly ScoredRow[]) => {
    if (variant === 'POISSON') return rows;
    return rows.filter(
      variant.startsWith('INDEPENDENT') ? isIndependent : isWithMarket,
    );
  };
  const summarizeOn = (rows: readonly ScoredRow[]) =>
    Object.fromEntries(
      VARIANTS.map((v) => [v, subsetOf(v, rows)] as const)
        .filter(([, subset]) => subset.length > 0)
        .map(([v, subset]) => [
          v,
          summarize(subset.map((r) => r.variants[v]!)),
        ]),
    );
  const pairedOn = (
    a: ConsensusVariant,
    b: ConsensusVariant,
    rows: readonly ScoredRow[],
  ): [string, PairedComparison] => [
    `${a}-${b}`,
    comparePaired(
      rows.map(({ row, variants }) => ({
        block: row.block,
        lossA: variants[a]!.logLoss,
        lossB: variants[b]!.logLoss,
      })),
    ),
  ];
  const independent = scored.filter(isIndependent);
  const withMarket = scored.filter(isWithMarket);
  const curves = VARIANTS.map((v) => [v, subsetOf(v, scored)] as const)
    .filter(([, subset]) => subset.length > 0)
    .map(
      ([v, subset]) =>
        [
          v,
          reliabilityCurve(
            subset.map(({ row, variants }) => ({
              probabilities: variants[v]!.p,
              outcome: outcomeOf(row, market),
            })),
          ),
        ] as const,
    );
  const competitions = [
    ...new Set(scored.map(({ row }) => row.competition)),
  ].sort();
  return {
    market,
    fits,
    testCount: {
      independent: independent.length,
      withMarket: withMarket.length,
    },
    overall: summarizeOn(scored),
    byCompetition: Object.fromEntries(
      competitions.map((c) => [
        c,
        summarizeOn(scored.filter(({ row }) => row.competition === c)),
      ]),
    ),
    paired: Object.fromEntries([
      pairedOn('INDEPENDENT_CALIBRATED', 'POISSON', independent),
      pairedOn('INDEPENDENT_CALIBRATED', 'INDEPENDENT', independent),
      ...(withMarket.length === 0
        ? []
        : [
            pairedOn('CONSENSUS_CALIBRATED', 'POISSON', withMarket),
            pairedOn('CONSENSUS_CALIBRATED', 'MARKET', withMarket),
            pairedOn(
              'INDEPENDENT_CALIBRATED',
              'MARKET',
              withMarket.filter(isIndependent),
            ),
          ]),
    ]),
    reliability: Object.fromEntries(curves),
    expectedCalibrationError: Object.fromEntries(
      curves.map(([v, curve]) => [v, expectedCalibrationError(curve)]),
    ),
  };
}

/**
 * Calibrated probabilities of the three markets by test match, in row order. All or nothing: an
 * archived consensus always holds its three markets, so one market without a pool leaves the
 * whole horizon out. The error stays in the fit report of that market; the comparison is
 * deterministic and can be run again once the cause is fixed.
 */
function finalPredictions(
  matchResult: readonly ScoredRow[],
  overUnder: readonly ScoredRow[],
  btts: readonly ScoredRow[],
): Map<string, ConsensusPrediction> {
  const predictions = new Map<string, ConsensusPrediction>();
  matchResult.forEach(({ row, variants: mr }, i) => {
    const ou = overUnder[i].variants;
    const bt = btts[i].variants.INDEPENDENT_CALIBRATED?.p;
    const build = (
      m: readonly number[] | undefined,
      o: readonly number[] | undefined,
    ): MarketProbabilities | null =>
      m && o && bt
        ? {
            homeWin: m[0],
            draw: m[1],
            awayWin: m[2],
            over25: o[0],
            under25: o[1],
            bttsYes: bt[0],
            bttsNo: bt[1],
          }
        : null;
    predictions.set(row.id, {
      independent: build(
        mr.INDEPENDENT_CALIBRATED?.p,
        ou.INDEPENDENT_CALIBRATED?.p,
      ),
      consensus: build(mr.CONSENSUS_CALIBRATED?.p, ou.CONSENSUS_CALIBRATED?.p),
    });
  });
  return predictions;
}
