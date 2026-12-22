/**
 * Paired loss comparison on a constant perimeter. Mean difference (A - B) with a cluster-robust
 * standard error over time blocks (e.g. calendar weeks): matches of the same block are not
 * treated as independent. Analytic, no resampling (bootstrap is out of scope in Stage 1).
 */
export interface PairedLoss {
  readonly block: string;
  readonly lossA: number;
  readonly lossB: number;
}

export interface PairedComparison {
  readonly count: number;
  readonly blocks: number;
  /** Mean of lossA - lossB: negative means A is better. */
  readonly meanDifference: number | null;
  readonly standardError: number | null;
  readonly z: number | null;
}

export function comparePaired(pairs: readonly PairedLoss[]): PairedComparison {
  const n = pairs.length;
  if (n === 0) {
    return {
      count: 0,
      blocks: 0,
      meanDifference: null,
      standardError: null,
      z: null,
    };
  }
  // Canonical order (block, difference) so that the result does not depend on input order.
  const diffs = pairs
    .map((p) => ({ block: p.block, d: p.lossA - p.lossB }))
    .sort((a, b) =>
      a.block < b.block ? -1 : a.block > b.block ? 1 : a.d - b.d,
    );
  const sums = new Map<string, { sum: number; count: number }>();
  let total = 0;
  for (const { block, d } of diffs) {
    total += d;
    const b = sums.get(block) ?? { sum: 0, count: 0 };
    b.sum += d;
    b.count += 1;
    sums.set(block, b);
  }
  const mean = total / n;
  const g = sums.size;
  if (g < 2) {
    return {
      count: n,
      blocks: g,
      meanDifference: mean,
      standardError: null,
      z: null,
    };
  }
  let ss = 0;
  for (const key of [...sums.keys()].sort()) {
    const b = sums.get(key)!;
    ss += (b.sum - b.count * mean) ** 2;
  }
  // Small-sample correction g / (g - 1).
  const se = Math.sqrt((ss * g) / (g - 1)) / n;
  return {
    count: n,
    blocks: g,
    meanDifference: mean,
    standardError: se,
    z: se > 0 ? mean / se : null,
  };
}

/** ISO-like week block "YYYY-Www" (UTC, Monday start) of an epoch-ms instant. */
export function weekBlock(epochMs: number): string {
  const day = Math.floor(epochMs / 86_400_000);
  // 1970-01-01 was a Thursday; shift so that weeks start on Monday.
  const monday = day - ((((day + 3) % 7) + 7) % 7);
  return `W${monday}`;
}
