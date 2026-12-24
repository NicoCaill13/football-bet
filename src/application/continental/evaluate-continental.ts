import { COMPETITION_CATALOG } from '../../domain/competition/competition-catalog';
import {
  comparePaired,
  PairedComparison,
  weekBlock,
} from '../../domain/evaluation/paired-comparison';
import { CONTINENTAL_FIT_VERSION } from '../../domain/model/continental-fit';
import { EloConfig } from '../../domain/model/elo';
import { buildLeagueTimeline } from '../../domain/model/information-set';
import {
  MarketScores,
  MetricSummary,
  Score,
  scoreMatchResult,
  scorePrediction,
  summarize,
} from '../../domain/model/metrics';
import { NationalStrengths } from '../../domain/model/national-strengths';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { canonicalJson } from '../../domain/shared/canonical-json';
import { runElo } from '../comparison/elo-model';
import { datasetFingerprint } from '../manifests/manifest-builder';
import {
  BacktestDataSource,
  Hasher,
  MatchResultProbabilities,
} from '../ports/backtest-store';
import {
  ContinentalRow,
  ContinentalRun,
  ContinentalVariant,
  runContinental,
  variantKey,
} from './continental-model';

export const CONTINENTAL_EVALUATION_VERSION = 'continental-evaluation-v1';
const MODE = 'ESTIMATED_SIMULATION' as const;

export interface ContinentalEvaluationConfig {
  readonly competition: string;
  readonly strengthLeagues: readonly string[];
  readonly national: { readonly xiPerDay: number; readonly nu: number };
  readonly minimumEffectiveSampleSize: number;
  readonly minimumLeagueLinks: number;
  readonly primaryHorizonMinutes: number;
  readonly horizonsMinutes: readonly number[];
  readonly warmUpSeasons: readonly string[];
  readonly selectionSeason: string;
  readonly testSeason: string;
  readonly grid: {
    /** Ordered from the weakest to the strongest penalty; null means no league effect. */
    readonly kappa: readonly (number | null)[];
    readonly halfLifeDays: readonly number[];
  };
  readonly elo: EloConfig;
}

/** Stage 3 protocol, validated 2026-12-24. National and Elo settings are the Stage 2 ones. */
export const UCL_EVALUATION_CONFIG: ContinentalEvaluationConfig = Object.freeze(
  {
    competition: 'UCL',
    strengthLeagues: COMPETITION_CATALOG.filter(
      (c) => c.kind === 'DOMESTIC_LEAGUE',
    ).map((c) => c.code),
    national: { xiPerDay: 0.0019, nu: 0.01 },
    minimumEffectiveSampleSize: 8,
    minimumLeagueLinks: 5,
    primaryHorizonMinutes: 10,
    horizonsMinutes: [10, 60, 1440],
    warmUpSeasons: ['2023-2024'],
    selectionSeason: '2024-2025',
    testSeason: '2025-2026',
    grid: { kappa: [0.01, 0.03, 0.1, 0.3, null], halfLifeDays: [365, 730] },
    elo: {
      initialRating: 1500,
      k: 10,
      homeAdvantage: 40,
      seasonRegression: 0.2,
    },
  },
);

/**
 * Settings frozen by the selection on 2024-2025. The test season cannot be read while this is
 * null, and is evaluated with exactly these settings.
 */
export const FROZEN_UCL_VARIANT: ContinentalVariant | null = {
  effects: 'SYMMETRIC',
  kappa: 0.1,
  halfLifeDays: 730,
};

export class TestSeasonLockedError extends Error {}

export type EvaluationPhase =
  | { readonly kind: 'SELECTION' }
  | { readonly kind: 'TEST'; readonly frozen: ContinentalVariant | null };

type Group = 'ALL' | 'BIG_FIVE' | 'CONTEXT';

export interface ModelScores {
  readonly count: number;
  readonly matchResult: MetricSummary;
  readonly overUnder25: MetricSummary | null;
  readonly btts: MetricSummary | null;
  /** Mean Log-Loss of the three markets; null for a 1X2-only model. */
  readonly meanLogLoss: number | null;
}

export interface GroupReport {
  readonly count: number;
  readonly models: Readonly<Record<string, ModelScores>>;
  /** Selected model minus reference, by reference then market; negative favours the model. */
  readonly paired: Readonly<
    Record<string, Readonly<Record<string, PairedComparison>>>
  >;
  readonly goals: {
    readonly predictedHome: number;
    readonly predictedAway: number;
    readonly observedHome: number;
    readonly observedAway: number;
  } | null;
}

export interface HorizonReport {
  readonly horizonMinutes: number;
  readonly skips: ContinentalRun['skips'];
  readonly groups: Readonly<Record<Group, GroupReport>>;
}

export interface SelectionReport {
  readonly count: number;
  readonly grid: readonly {
    readonly variant: ContinentalVariant;
    readonly criterion: number;
  }[];
  readonly bestSymmetric: ContinentalVariant;
  /** SEPARATE minus SYMMETRIC at the same settings; kept only below minus one standard error. */
  readonly separateEffects: {
    readonly comparison: PairedComparison;
    readonly retained: boolean;
  } | null;
}

export interface ContinentalEvaluationReport {
  readonly version: string;
  readonly fitVersion: string;
  readonly engineVersion: string;
  readonly phase: EvaluationPhase['kind'];
  readonly season: string;
  readonly config: ContinentalEvaluationConfig;
  readonly configSha256: string;
  readonly datasetSha256: string;
  readonly selection: SelectionReport | null;
  readonly selected: ContinentalVariant;
  readonly horizons: readonly HorizonReport[];
  /** Selected model better than past frequencies in mean Log-Loss, on the deciding group. */
  readonly gate: {
    readonly group: Group;
    readonly meanDifference: number | null;
    readonly passed: boolean;
  };
}

const meanLogLoss = (s: MarketScores): number =>
  (s.matchResult.logLoss + s.overUnder25.logLoss + s.btts.logLoss) / 3;

const score = (p: MarketProbabilities, r: ContinentalRow): MarketScores =>
  scorePrediction(p, r.homeGoals, r.awayGoals);

const isBigFive = (code: string): boolean =>
  COMPETITION_CATALOG.find((c) => c.code === code)?.status === 'IN_PIPELINE';

const paired = (
  rows: readonly ContinentalRow[],
  a: (r: ContinentalRow) => number,
  b: (r: ContinentalRow) => number,
): PairedComparison =>
  comparePaired(
    rows.map((r) => ({
      block: weekBlock(r.kickoffAt),
      lossA: a(r),
      lossB: b(r),
    })),
  );

export async function evaluateContinental(deps: {
  readonly source: BacktestDataSource;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly phase: EvaluationPhase;
  readonly config?: ContinentalEvaluationConfig;
}): Promise<ContinentalEvaluationReport> {
  const config = deps.config ?? UCL_EVALUATION_CONFIG;
  const { phase } = deps;
  if (phase.kind === 'TEST' && !phase.frozen) {
    throw new TestSeasonLockedError(
      `${config.testSeason} is locked: no frozen settings.`,
    );
  }
  const season =
    phase.kind === 'TEST' ? config.testSeason : config.selectionSeason;
  // The test season is not even loaded outside the test phase.
  const seasons = [
    ...config.warmUpSeasons,
    config.selectionSeason,
    ...(phase.kind === 'TEST' ? [config.testSeason] : []),
  ];
  const cup = await deps.source.loadLeague(config.competition, seasons);
  const leagues = [];
  for (const code of config.strengthLeagues) {
    leagues.push(await deps.source.loadLeague(code));
  }
  const strengths = new NationalStrengths(
    leagues.map((l) => ({
      code: l.competitionCode,
      timeline: buildLeagueTimeline(l.records, MODE),
    })),
    {
      ...config.national,
      minimumEffectiveSampleSize: config.minimumEffectiveSampleSize,
    },
  );
  const run = (
    horizonMinutes: number,
    variants: readonly ContinentalVariant[],
  ): ContinentalRun =>
    runContinental({
      records: cup.records,
      mode: MODE,
      strengths,
      leagueCodes: config.strengthLeagues,
      minimumLeagueLinks: config.minimumLeagueLinks,
      trainingHorizonMinutes: config.primaryHorizonMinutes,
      horizonMinutes,
      targetSeasons: new Set([season]),
      variants,
    });

  let selection: SelectionReport | null = null;
  let selected: ContinentalVariant;
  if (phase.kind === 'TEST') {
    selected = phase.frozen!;
  } else {
    selection = select(config, (v) => run(config.primaryHorizonMinutes, v));
    selected = selection.separateEffects?.retained
      ? { ...selection.bestSymmetric, effects: 'SEPARATE' }
      : selection.bestSymmetric;
  }

  const cupIds = new Set(cup.records.map((r) => r.matchId));
  const elo = runElo({
    timeline: buildLeagueTimeline(cup.records, MODE),
    records: [...cup.records, ...leagues.flatMap((l) => l.records)],
    config: config.elo,
    horizonsMinutes: config.horizonsMinutes,
    seasons: new Set([season]),
    isTarget: (r) => cupIds.has(r.matchId),
  });

  const noLeagueEffect: ContinentalVariant = {
    effects: 'SYMMETRIC',
    kappa: null,
    halfLifeDays: selected.halfLifeDays,
  };
  const horizons = config.horizonsMinutes.map((h): HorizonReport => {
    const { rows, skips } = run(h, [selected, noLeagueEffect]);
    const eloByMatch = new Map(
      elo.rows.get(h)!.map((r) => [r.matchId, r.probabilities]),
    );
    const report = (g: Group) =>
      reportGroup(
        rows.filter((r) => {
          const bigFive = isBigFive(r.homeLeague) && isBigFive(r.awayLeague);
          return g === 'ALL' || bigFive === (g === 'BIG_FIVE');
        }),
        variantKey(selected),
        variantKey(noLeagueEffect),
        eloByMatch,
      );
    return {
      horizonMinutes: h,
      skips,
      groups: {
        ALL: report('ALL'),
        BIG_FIVE: report('BIG_FIVE'),
        CONTEXT: report('CONTEXT'),
      },
    };
  });
  const group: Group = phase.kind === 'TEST' ? 'BIG_FIVE' : 'ALL';
  const meanDifference = horizons.find(
    (h) => h.horizonMinutes === config.primaryHorizonMinutes,
  )!.groups[group].paired.FREQUENCIES.MEAN.meanDifference;
  return {
    version: CONTINENTAL_EVALUATION_VERSION,
    fitVersion: CONTINENTAL_FIT_VERSION,
    engineVersion: deps.engineVersion,
    phase: phase.kind,
    season,
    config,
    configSha256: deps.hasher.sha256(canonicalJson(config)),
    datasetSha256: datasetFingerprint([cup, ...leagues], deps.hasher),
    selection,
    selected,
    horizons,
    gate: {
      group,
      meanDifference,
      passed: meanDifference !== null && meanDifference < 0,
    },
  };
}

/** Lowest mean Log-Loss over the grid; ties go to the stronger penalty. */
function select(
  config: ContinentalEvaluationConfig,
  run: (variants: readonly ContinentalVariant[]) => ContinentalRun,
): SelectionReport {
  const symmetric = config.grid.halfLifeDays.flatMap((halfLifeDays) =>
    config.grid.kappa.map((kappa): ContinentalVariant => ({
      effects: 'SYMMETRIC',
      kappa,
      halfLifeDays,
    })),
  );
  const separate = symmetric
    .filter((v) => v.kappa !== null)
    .map((v): ContinentalVariant => ({ ...v, effects: 'SEPARATE' }));
  const { rows } = run([...symmetric, ...separate]);
  if (rows.length === 0) throw new Error('No covered match to select on.');
  const loss = (v: ContinentalVariant) => (r: ContinentalRow) =>
    meanLogLoss(score(r.variants[variantKey(v)].poisson, r));
  const strength = (v: ContinentalVariant) => v.kappa ?? Infinity;
  const grid = symmetric.map((variant) => ({
    variant,
    criterion: rows.reduce((s, r) => s + loss(variant)(r), 0) / rows.length,
  }));
  const best = grid.reduce((a, b) =>
    b.criterion < a.criterion ||
    (b.criterion === a.criterion && strength(b.variant) > strength(a.variant))
      ? b
      : a,
  ).variant;
  let separateEffects: SelectionReport['separateEffects'] = null;
  if (best.kappa !== null) {
    const comparison = paired(
      rows,
      loss({ ...best, effects: 'SEPARATE' }),
      loss(best),
    );
    separateEffects = {
      comparison,
      retained:
        comparison.meanDifference !== null &&
        comparison.standardError !== null &&
        comparison.meanDifference < -comparison.standardError,
    };
  }
  return { count: rows.length, grid, bestSymmetric: best, separateEffects };
}

function reportGroup(
  rows: readonly ContinentalRow[],
  selectedKey: string,
  noLeagueKey: string,
  elo: ReadonlyMap<string, MatchResultProbabilities>,
): GroupReport {
  const goalModel = (
    p: (r: ContinentalRow) => MarketProbabilities | null,
  ): ModelScores => {
    const scores = rows.flatMap((r) => {
      const q = p(r);
      return q ? [score(q, r)] : [];
    });
    return {
      count: scores.length,
      matchResult: summarize(scores.map((s) => s.matchResult)),
      overUnder25: summarize(scores.map((s) => s.overUnder25)),
      btts: summarize(scores.map((s) => s.btts)),
      meanLogLoss: summarize(
        scores.map((s) => ({ logLoss: meanLogLoss(s), brier: 0 })),
      ).logLoss,
    };
  };
  const selected = (r: ContinentalRow) => r.variants[selectedKey].poisson;
  const eloRows = rows.filter((r) => elo.has(r.matchId));
  const eloScore = (r: ContinentalRow): Score =>
    scoreMatchResult(elo.get(r.matchId)!, r.homeGoals, r.awayGoals);
  const against = (q: (r: ContinentalRow) => MarketProbabilities) => {
    const by = (f: (s: MarketScores) => number) =>
      paired(
        rows,
        (r) => f(score(selected(r), r)),
        (r) => f(score(q(r), r)),
      );
    return {
      MEAN: by(meanLogLoss),
      MATCH_RESULT: by((s) => s.matchResult.logLoss),
      OVER_UNDER_2_5: by((s) => s.overUnder25.logLoss),
      BTTS: by((s) => s.btts.logLoss),
    };
  };
  const mean = (f: (r: ContinentalRow) => number) =>
    rows.reduce((s, r) => s + f(r), 0) / rows.length;
  return {
    count: rows.length,
    models: {
      SELECTED: goalModel(selected),
      SELECTED_DIXON_COLES: goalModel(
        (r) => r.variants[selectedKey].dixonColes,
      ),
      NO_LEAGUE_EFFECT: goalModel((r) => r.variants[noLeagueKey].poisson),
      FREQUENCIES: goalModel((r) => r.frequencies),
      ELO: {
        count: eloRows.length,
        matchResult: summarize(eloRows.map(eloScore)),
        overUnder25: null,
        btts: null,
        meanLogLoss: null,
      },
    },
    paired: {
      FREQUENCIES: against((r) => r.frequencies),
      NO_LEAGUE_EFFECT: against((r) => r.variants[noLeagueKey].poisson),
      ELO: {
        MATCH_RESULT: paired(
          eloRows,
          (r) => score(selected(r), r).matchResult.logLoss,
          (r) => eloScore(r).logLoss,
        ),
      },
    },
    goals:
      rows.length === 0
        ? null
        : {
            predictedHome: mean(
              (r) => r.variants[selectedKey].expectedGoals.home,
            ),
            predictedAway: mean(
              (r) => r.variants[selectedKey].expectedGoals.away,
            ),
            observedHome: mean((r) => r.homeGoals),
            observedAway: mean((r) => r.awayGoals),
          },
  };
}
