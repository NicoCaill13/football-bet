import {
  bootstrapVerdict,
  DEFAULT_BOOTSTRAP_CRITERION,
  drawStream,
  lowerQuantile,
  weekMultiplicities,
} from './temporal-bootstrap';

describe('temporal bootstrap', () => {
  const weeks = Array.from({ length: 200 }, (_, i) => `W${i}`);

  it('draws as many weeks as there are, with replacement', () => {
    const m = weekMultiplicities(weeks, 42, 0);
    expect([...m.values()].reduce((s, k) => s + k, 0)).toBe(200);
    expect(m.size).toBeLessThan(200);
    // About 1 - 1/e of the weeks appear at least once.
    expect(m.size / 200).toBeGreaterThan(0.55);
    expect(m.size / 200).toBeLessThan(0.71);
  });

  it('is reproducible per (seed, draw) and independent of the order draws run in', () => {
    const forward = [0, 1, 2, 3].map((i) => weekMultiplicities(weeks, 42, i));
    const backward = [3, 2, 1, 0]
      .map((i) => weekMultiplicities(weeks, 42, i))
      .reverse();
    expect(forward).toEqual(backward);
    expect(weekMultiplicities(weeks, 42, 0)).not.toEqual(
      weekMultiplicities(weeks, 42, 1),
    );
    expect(weekMultiplicities(weeks, 42, 0)).not.toEqual(
      weekMultiplicities(weeks, 43, 0),
    );
  });

  it('streams are uniform-looking in [0, 1)', () => {
    const next = drawStream(42, 7);
    const xs = Array.from({ length: 20000 }, next);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean).toBeGreaterThan(0.49);
    expect(mean).toBeLessThan(0.51);
  });

  it('lower quantile is the ceil(q n)-th smallest value', () => {
    const xs = Array.from({ length: 300 }, (_, i) => i + 1);
    expect(lowerQuantile(xs, 0.1)).toBe(30);
    expect(lowerQuantile([5], 0.1)).toBe(5);
    expect(lowerQuantile([], 0.1)).toBeNull();
  });

  it('verdict: PASS needs >= 285 successes and a positive 0.1 quantile', () => {
    const c = DEFAULT_BOOTSTRAP_CRITERION;
    const gains = Array.from({ length: 300 }, (_, i) =>
      i < 29 ? -0.001 : 0.002,
    );
    expect(bootstrapVerdict(gains, c).verdict).toBe('PASS');
    const borderline = Array.from({ length: 300 }, (_, i) =>
      i < 30 ? -0.001 : 0.002,
    );
    expect(bootstrapVerdict(borderline, c).verdict).toBe('FAIL');
    const failures = gains.map((g, i) => (i < 16 ? null : g));
    expect(bootstrapVerdict(failures, c)).toMatchObject({
      successes: 284,
      verdict: 'INCONCLUSIVE',
    });
  });
});
