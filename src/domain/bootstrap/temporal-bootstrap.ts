/**
 * Temporal bootstrap by UTC calendar weeks (spec 9.2): whole training weeks are drawn with
 * replacement, jointly for all competitions; a week drawn k times multiplies the weight of its
 * matches by k (no re-dating, no re-ordering). Draw i uses its own stream derived from
 * (seed, i), so results do not depend on how draws are split across workers.
 */
export const TEMPORAL_BOOTSTRAP_VERSION = 'temporal-bootstrap-weeks-v1';

export interface BootstrapCriterion {
  readonly draws: number;
  readonly quantile: number;
  readonly minimumSuccesses: number;
  readonly seed: number;
}

export const DEFAULT_BOOTSTRAP_CRITERION: BootstrapCriterion = Object.freeze({
  draws: 300,
  quantile: 0.1,
  minimumSuccesses: 285,
  seed: 42,
});

/** SplitMix32-style mixing of (seed, index) into a 32-bit state. */
function mix(seed: number, index: number): number {
  let z =
    (Math.imul(seed >>> 0, 0x9e3779b1) + Math.imul(index + 1, 0x85ebca6b)) >>>
    0;
  z = Math.imul(z ^ (z >>> 16), 0x21f0aaad) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x735a2d97) >>> 0;
  return (z ^ (z >>> 15)) >>> 0;
}

/** Mulberry32 stream for draw `index`: deterministic uniforms in [0, 1). */
export function drawStream(seed: number, index: number): () => number {
  let a = mix(seed, index);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Multiplicity of each week after drawing weeks.length weeks with replacement. */
export function weekMultiplicities(
  weeks: readonly string[],
  seed: number,
  index: number,
): Map<string, number> {
  const next = drawStream(seed, index);
  const out = new Map<string, number>();
  for (let i = 0; i < weeks.length; i++) {
    const w = weeks[Math.floor(next() * weeks.length)];
    out.set(w, (out.get(w) ?? 0) + 1);
  }
  return out;
}

/** Lower empirical quantile: the ceil(q n)-th smallest value (type 1). */
export function lowerQuantile(
  values: readonly number[],
  q: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}

export type BootstrapVerdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE';

export interface BootstrapSummary {
  readonly draws: number;
  readonly successes: number;
  readonly quantile: number;
  /** Quantile q of the gain over successful draws; > 0 required to pass. */
  readonly gainQuantile: number | null;
  readonly gainMean: number | null;
  readonly verdict: BootstrapVerdict;
}

/**
 * gains[i] = Log-Loss(reference) - Log-Loss(candidate) on the test perimeter for draw i, or null
 * when the draw failed. PASS needs at least minimumSuccesses successes and a positive quantile.
 */
export function bootstrapVerdict(
  gains: readonly (number | null)[],
  criterion: BootstrapCriterion,
): BootstrapSummary {
  const ok = gains.filter((g): g is number => g !== null && Number.isFinite(g));
  const gainQuantile = lowerQuantile(ok, criterion.quantile);
  const verdict: BootstrapVerdict =
    ok.length < criterion.minimumSuccesses
      ? 'INCONCLUSIVE'
      : gainQuantile! > 0
        ? 'PASS'
        : 'FAIL';
  return {
    draws: gains.length,
    successes: ok.length,
    quantile: criterion.quantile,
    gainQuantile,
    gainMean: ok.length ? ok.reduce((s, g) => s + g, 0) / ok.length : null,
    verdict,
  };
}
