import { MarketProbabilities } from './score-matrix';

/**
 * Probabilistic scores on a regulation-time result (90 minutes, stoppage time included).
 * Log-Loss: -ln p(observed outcome). Brier: 1X2 uses the multiclass sum over three outcomes;
 * Over/Under 2.5 and BTTS use the binary form (p - o)^2 on the "over" / "yes" outcome.
 */
export interface MarketScores {
  readonly matchResult: { readonly logLoss: number; readonly brier: number };
  readonly overUnder25: { readonly logLoss: number; readonly brier: number };
  readonly btts: { readonly logLoss: number; readonly brier: number };
}

export interface Score {
  readonly logLoss: number;
  readonly brier: number;
}

/** 1X2 score (multiclass Brier) of a home / draw / away distribution. */
export function scoreMatchResult(
  p: {
    readonly homeWin: number;
    readonly draw: number;
    readonly awayWin: number;
  },
  homeGoals: number,
  awayGoals: number,
): Score {
  const h = homeGoals > awayGoals ? 1 : 0;
  const d = homeGoals === awayGoals ? 1 : 0;
  const a = homeGoals < awayGoals ? 1 : 0;
  const observed = h ? p.homeWin : d ? p.draw : p.awayWin;
  return {
    logLoss: -Math.log(observed),
    brier: (p.homeWin - h) ** 2 + (p.draw - d) ** 2 + (p.awayWin - a) ** 2,
  };
}

/** Binary score on the "over" / "yes" outcome probability. */
export function scoreBinary(
  pYes: number,
  pNo: number,
  observedYes: boolean,
): Score {
  const o = observedYes ? 1 : 0;
  return {
    logLoss: -Math.log(observedYes ? pYes : pNo),
    brier: (pYes - o) ** 2,
  };
}

export const isOver25 = (homeGoals: number, awayGoals: number): boolean =>
  homeGoals + awayGoals >= 3;
export const isBttsYes = (homeGoals: number, awayGoals: number): boolean =>
  homeGoals >= 1 && awayGoals >= 1;

/** Share of each outcome among past scores: the naive forecast. NaN without any score. */
export function outcomeFrequencies(
  scores: readonly {
    readonly homeGoals: number;
    readonly awayGoals: number;
  }[],
): MarketProbabilities {
  const share = (test: (h: number, a: number) => boolean) =>
    scores.filter((s) => test(s.homeGoals, s.awayGoals)).length / scores.length;
  return {
    homeWin: share((h, a) => h > a),
    draw: share((h, a) => h === a),
    awayWin: share((h, a) => h < a),
    over25: share(isOver25),
    under25: share((h, a) => !isOver25(h, a)),
    bttsYes: share(isBttsYes),
    bttsNo: share((h, a) => !isBttsYes(h, a)),
  };
}

export function scorePrediction(
  p: MarketProbabilities,
  homeGoals: number,
  awayGoals: number,
): MarketScores {
  return {
    matchResult: scoreMatchResult(p, homeGoals, awayGoals),
    overUnder25: scoreBinary(
      p.over25,
      p.under25,
      isOver25(homeGoals, awayGoals),
    ),
    btts: scoreBinary(p.bttsYes, p.bttsNo, isBttsYes(homeGoals, awayGoals)),
  };
}

export interface MetricSummary {
  readonly count: number;
  readonly logLoss: number | null;
  readonly brier: number | null;
}

/** Means over a fixed-order list; null when empty (never a fabricated zero). */
export function summarize(
  values: readonly { readonly logLoss: number; readonly brier: number }[],
): MetricSummary {
  if (values.length === 0) return { count: 0, logLoss: null, brier: null };
  let ll = 0;
  let br = 0;
  for (const v of values) {
    ll += v.logLoss;
    br += v.brier;
  }
  return {
    count: values.length,
    logLoss: ll / values.length,
    brier: br / values.length,
  };
}
