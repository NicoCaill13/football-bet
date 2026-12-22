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

export function scorePrediction(
  p: MarketProbabilities,
  homeGoals: number,
  awayGoals: number,
): MarketScores {
  const h = homeGoals > awayGoals ? 1 : 0;
  const d = homeGoals === awayGoals ? 1 : 0;
  const a = homeGoals < awayGoals ? 1 : 0;
  const over = homeGoals + awayGoals >= 3 ? 1 : 0;
  const yes = homeGoals >= 1 && awayGoals >= 1 ? 1 : 0;
  const observed1x2 = h ? p.homeWin : d ? p.draw : p.awayWin;
  return {
    matchResult: {
      logLoss: -Math.log(observed1x2),
      brier: (p.homeWin - h) ** 2 + (p.draw - d) ** 2 + (p.awayWin - a) ** 2,
    },
    overUnder25: {
      logLoss: -Math.log(over ? p.over25 : p.under25),
      brier: (p.over25 - over) ** 2,
    },
    btts: {
      logLoss: -Math.log(yes ? p.bttsYes : p.bttsNo),
      brier: (p.bttsYes - yes) ** 2,
    },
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
