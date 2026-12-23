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
  const markets: ConsensusMarketReport[] = [];
  const final = new Map<
    string,
    Partial<Record<ConsensusMarket, Partial<Record<ConsensusKind, number[]>>>>
  >();
  const put = (
    id: string,
    m: ConsensusMarket,
    k: ConsensusKind,
    p: number[],
  ) => {
    const e = final.get(id) ?? {};
    e[m] = { ...(e[m] ?? {}), [k]: p };
    final.set(id, e);
  };

  for (const market of ['MATCH_RESULT', 'OVER_UNDER_2_5', 'BTTS'] as const) {
    const fits: ConsensusFitReport[] = [];
    const pools = new Map<ConsensusKind, FittedPool>();
    for (const kind of ['INDEPENDENT', 'CONSENSUS'] as const) {
      const sources = SOURCES[market][kind];
      if (sources.length === 0) {
        fits.push({
          kind,
          sources,
          validationCount: 0,
          weights: null,
          calibration: null,
          error: 'NO_MARKET_ODDS',
        });
        continue;
      }
      const obs = validation.flatMap((r) => {
        const probabilities = sources.map((s) => vector(r, market, s));
        return probabilities.every((p) => p !== null)
          ? [
              {
                probabilities: probabilities as number[][],
                outcome: outcomeOf(r, market),
              },
            ]
          : [];
      });
      const w = fitSimplexWeights(obs);
      if (!w.ok) {
        fits.push({
          kind,
          sources,
          validationCount: obs.length,
          weights: null,
          calibration: null,
          error: `WEIGHTS_${w.error}`,
        });
        continue;
      }
      const c = fitOutputCalibration(
        obs.map((o) => ({
          probabilities: mixProbabilities(o.probabilities, w.value.weights),
          outcome: o.outcome,
        })),
      );
      if (!c.ok) {
        fits.push({
          kind,
          sources,
          validationCount: obs.length,
          weights: null,
          calibration: null,
          error: `CALIBRATION_${c.error}`,
        });
        continue;
      }
      pools.set(kind, {
        sources,
        weights: w.value.weights,
        calibration: c.value.parameters,
      });
      fits.push({
        kind,
        sources,
        validationCount: obs.length,
        weights: Object.fromEntries(
          sources.map((s, i) => [s, w.value.weights[i]]),
        ),
        calibration: c.value.parameters,
        error: null,
      });
    }

    // Test: per row, every available variant.
    type Scored = Partial<
      Record<ConsensusVariant, { p: number[]; logLoss: number; brier: number }>
    >;
    const scored = new Map<string, Scored>();
    for (const r of test) {
      const s: Scored = {};
      const add = (v: ConsensusVariant, p: number[]) => {
        s[v] = { p, ...score(p, r, market) };
      };
      add('POISSON', [...vector(r, market, 'POISSON')!]);
      const m = vector(r, market, 'MARKET');
      if (m) add('MARKET', [...m]);
      for (const [kind, raw, cal] of [
        ['INDEPENDENT', 'INDEPENDENT', 'INDEPENDENT_CALIBRATED'],
        ['CONSENSUS', 'CONSENSUS', 'CONSENSUS_CALIBRATED'],
      ] as const) {
        const pool = pools.get(kind);
        if (!pool) continue;
        const probs = pool.sources.map((src) => vector(r, market, src));
        if (probs.some((p) => p === null)) continue;
        const mixed = mixProbabilities(probs as number[][], pool.weights);
        const calibrated = applyCalibration(mixed, pool.calibration);
        add(raw, mixed);
        add(cal, calibrated);
        put(r.id, market, kind, calibrated);
      }
      scored.set(r.id, s);
    }
    const variants: ConsensusVariant[] = [
      'POISSON',
      'MARKET',
      'INDEPENDENT',
      'INDEPENDENT_CALIBRATED',
      'CONSENSUS',
      'CONSENSUS_CALIBRATED',
    ];
    const independentIds = test
      .filter((r) => scored.get(r.id)!.INDEPENDENT_CALIBRATED)
      .map((r) => r.id);
    // The with-market subset never depends on the independent fit (each kind can SKIP alone).
    const withMarketIds = test
      .map((r) => r.id)
      .filter(
        (id) => scored.get(id)!.CONSENSUS_CALIBRATED && scored.get(id)!.MARKET,
      );
    const withMarket = new Set(withMarketIds);
    const independent = new Set(independentIds);
    const testIds = test.map((r) => r.id);
    const idsFor = (v: ConsensusVariant, ids: readonly string[]) =>
      v === 'MARKET' || v.startsWith('CONSENSUS')
        ? ids.filter((id) => withMarket.has(id))
        : v.startsWith('INDEPENDENT')
          ? ids.filter((id) => independent.has(id))
          : ids;
    const summarizeOn = (ids: readonly string[]) =>
      Object.fromEntries(
        variants
          .map((v) => [v, idsFor(v, ids)] as const)
          .filter(([, vIds]) => vIds.length > 0)
          .map(([v, vIds]) => [
            v,
            summarize(vIds.map((id) => scored.get(id)![v]!)),
          ]),
      );
    const rowById = new Map(test.map((r) => [r.id, r]));
    const competitions = [...new Set(test.map((r) => r.competition))].sort();
    const pairedOn = (
      a: ConsensusVariant,
      b: ConsensusVariant,
      ids: readonly string[],
    ) =>
      comparePaired(
        ids.map((id) => ({
          block: rowById.get(id)!.block,
          lossA: scored.get(id)![a]!.logLoss,
          lossB: scored.get(id)![b]!.logLoss,
        })),
      );
    const paired: Record<string, PairedComparison> = {
      'INDEPENDENT_CALIBRATED-POISSON': pairedOn(
        'INDEPENDENT_CALIBRATED',
        'POISSON',
        independentIds,
      ),
      'INDEPENDENT_CALIBRATED-INDEPENDENT': pairedOn(
        'INDEPENDENT_CALIBRATED',
        'INDEPENDENT',
        independentIds,
      ),
    };
    if (withMarketIds.length > 0) {
      paired['CONSENSUS_CALIBRATED-POISSON'] = pairedOn(
        'CONSENSUS_CALIBRATED',
        'POISSON',
        withMarketIds,
      );
      paired['CONSENSUS_CALIBRATED-MARKET'] = pairedOn(
        'CONSENSUS_CALIBRATED',
        'MARKET',
        withMarketIds,
      );
      paired['INDEPENDENT_CALIBRATED-MARKET'] = pairedOn(
        'INDEPENDENT_CALIBRATED',
        'MARKET',
        withMarketIds.filter((id) => independent.has(id)),
      );
    }
    const reliability: Partial<Record<ConsensusVariant, ReliabilityBin[]>> = {};
    const ece: Partial<Record<ConsensusVariant, number | null>> = {};
    for (const v of variants) {
      const vIds = idsFor(v, testIds);
      if (vIds.length === 0) continue;
      const curve = reliabilityCurve(
        vIds.map((id) => ({
          probabilities: scored.get(id)![v]!.p,
          outcome: outcomeOf(rowById.get(id)!, market),
        })),
      );
      reliability[v] = curve;
      ece[v] = expectedCalibrationError(curve);
    }
    markets.push({
      market,
      fits,
      testCount: {
        independent: independentIds.length,
        withMarket: withMarketIds.length,
      },
      overall: summarizeOn(testIds),
      byCompetition: Object.fromEntries(
        competitions.map((c) => [
          c,
          summarizeOn(
            testIds.filter((id) => rowById.get(id)!.competition === c),
          ),
        ]),
      ),
      paired,
      expectedCalibrationError: ece,
      reliability,
    });
  }

  const predictions = new Map<string, ConsensusPrediction>();
  for (const [id, e] of final) {
    const mr = e.MATCH_RESULT;
    const ou = e.OVER_UNDER_2_5;
    const bt = e.BTTS?.INDEPENDENT;
    const build = (
      m: number[] | undefined,
      o: number[] | undefined,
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
    predictions.set(id, {
      independent: build(mr?.INDEPENDENT, ou?.INDEPENDENT),
      consensus: build(mr?.CONSENSUS, ou?.CONSENSUS),
    });
  }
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
