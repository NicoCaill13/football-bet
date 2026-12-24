/** One-vs-rest reliability curve: equal-width bins of predicted probability. */
export interface ReliabilityBin {
  readonly lower: number;
  readonly upper: number;
  readonly count: number;
  readonly meanPredicted: number | null;
  readonly observedFrequency: number | null;
}

export function reliabilityCurve(
  observations: readonly {
    readonly probabilities: readonly number[];
    readonly outcome: number;
  }[],
  bins = 10,
): ReliabilityBin[] {
  const count = new Array<number>(bins).fill(0);
  const predicted = new Array<number>(bins).fill(0);
  const hits = new Array<number>(bins).fill(0);
  for (const o of observations)
    o.probabilities.forEach((p, k) => {
      const b = Math.min(bins - 1, Math.floor(p * bins));
      count[b] += 1;
      predicted[b] += p;
      if (k === o.outcome) hits[b] += 1;
    });
  return count.map((n, b) => ({
    lower: b / bins,
    upper: (b + 1) / bins,
    count: n,
    meanPredicted: n === 0 ? null : predicted[b] / n,
    observedFrequency: n === 0 ? null : hits[b] / n,
  }));
}

/** Expected calibration error: count-weighted mean |predicted - observed| over the bins. */
export function expectedCalibrationError(
  curve: readonly ReliabilityBin[],
): number | null {
  const total = curve.reduce((s, b) => s + b.count, 0);
  if (total === 0) return null;
  return curve.reduce(
    (s, b) =>
      b.count === 0
        ? s
        : s +
          (b.count / total) * Math.abs(b.meanPredicted! - b.observedFrequency!),
    0,
  );
}
