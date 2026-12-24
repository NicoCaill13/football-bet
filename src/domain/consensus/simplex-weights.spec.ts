import {
  fitSimplexWeights,
  mixProbabilities,
  PoolObservation,
  projectToSimplex,
} from './simplex-weights';

/** Deterministic LCG for synthetic data. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/** Outcomes drawn from a "true" 3-way distribution; model A = truth, B = uniform noise. */
function data(n: number): PoolObservation[] {
  const r = rng(42);
  const out: PoolObservation[] = [];
  for (let i = 0; i < n; i++) {
    const h = 0.2 + 0.5 * r();
    const truth = [h, 0.27, 1 - h - 0.27];
    const u = r();
    const outcome = u < truth[0] ? 0 : u < truth[0] + truth[1] ? 1 : 2;
    out.push({ probabilities: [truth, [1 / 3, 1 / 3, 1 / 3]], outcome });
  }
  return out;
}

describe('projectToSimplex', () => {
  it('projects onto the simplex and leaves simplex points unchanged', () => {
    expect(projectToSimplex([0.2, 0.3, 0.5])).toEqual([0.2, 0.3, 0.5]);
    const p = projectToSimplex([2, -1, 0.5]);
    expect(p.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 15);
    expect(p.every((x) => x >= 0)).toBe(true);
    expect(projectToSimplex([5, 0, 0])).toEqual([1, 0, 0]);
  });
});

describe('fitSimplexWeights', () => {
  it('puts (almost) all the weight on the informative model', () => {
    const r = fitSimplexWeights(data(4000));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.weights[0]).toBeGreaterThan(0.9);
    expect(r.value.weights.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 12);
  });

  it('reaches a stationary point: no feasible direction lowers the loss', () => {
    const d = data(3000);
    const r = fitSimplexWeights(d);
    if (!r.ok) throw new Error(r.error);
    const loss = (w: number[]) =>
      -d.reduce(
        (s, o) => s + Math.log(mixProbabilities(o.probabilities, w)[o.outcome]),
        0,
      ) / d.length;
    const w = r.value.weights as number[];
    for (const eps of [1e-3, -1e-3]) {
      const moved = projectToSimplex([w[0] + eps, w[1] - eps]);
      expect(loss(moved)).toBeGreaterThanOrEqual(r.value.meanLogLoss - 1e-9);
    }
  });

  it('is deterministic and rejects invalid input', () => {
    const d = data(500);
    expect(fitSimplexWeights(d)).toEqual(fitSimplexWeights(d));
    expect(fitSimplexWeights([])).toEqual({
      ok: false,
      error: 'NO_OBSERVATIONS',
    });
    expect(
      fitSimplexWeights([{ probabilities: [[0, 0.5, 0.5]], outcome: 0 }]),
    ).toEqual({ ok: false, error: 'INVALID_INPUT' });
  });
});
