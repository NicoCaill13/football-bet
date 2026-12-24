import {
  isBttsYes,
  isOver25,
  MetricSummary,
  Score,
  scoreBinary,
  scoreMatchResult,
  summarize,
} from '../../domain/model/metrics';

interface MarketTriplet {
  readonly homeWin: number;
  readonly draw: number;
  readonly awayWin: number;
  readonly over25?: number;
  readonly under25?: number;
  readonly bttsYes?: number;
  readonly bttsNo?: number;
}

export interface Scored {
  readonly matchResult: Score;
  readonly overUnder25: Score | null;
  readonly btts: Score | null;
}

export function scoreRow(p: MarketTriplet, hg: number, ag: number): Scored {
  return {
    matchResult: scoreMatchResult(p, hg, ag),
    overUnder25:
      p.over25 === undefined || p.under25 === undefined
        ? null
        : scoreBinary(p.over25, p.under25, isOver25(hg, ag)),
    btts:
      p.bttsYes === undefined || p.bttsNo === undefined
        ? null
        : scoreBinary(p.bttsYes, p.bttsNo, isBttsYes(hg, ag)),
  };
}

export const meanGoalLogLoss = (s: Scored): number =>
  (s.matchResult.logLoss + s.overUnder25!.logLoss + s.btts!.logLoss) / 3;

export interface ModelSummary {
  readonly count: number;
  readonly matchResult: MetricSummary;
  readonly overUnder25: MetricSummary | null;
  readonly btts: MetricSummary | null;
}

export function summarizeScored(
  scored: readonly Scored[],
  goalMarkets: boolean,
): ModelSummary {
  return {
    count: scored.length,
    matchResult: summarize(scored.map((s) => s.matchResult)),
    overUnder25: goalMarkets
      ? summarize(scored.map((s) => s.overUnder25!))
      : null,
    btts: goalMarkets ? summarize(scored.map((s) => s.btts!)) : null,
  };
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}
