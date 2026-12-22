import { comparePaired, weekBlock } from './paired-comparison';

describe('comparePaired', () => {
  it('returns nulls on an empty perimeter', () => {
    expect(comparePaired([])).toEqual({
      count: 0,
      blocks: 0,
      meanDifference: null,
      standardError: null,
      z: null,
    });
  });

  it('computes the mean difference and a cluster-robust standard error', () => {
    const pairs = [
      { block: 'w1', lossA: 1.0, lossB: 1.1 },
      { block: 'w1', lossA: 0.9, lossB: 1.0 },
      { block: 'w2', lossA: 1.2, lossB: 1.0 },
      { block: 'w3', lossA: 0.8, lossB: 1.0 },
    ];
    const r = comparePaired(pairs);
    expect(r.count).toBe(4);
    expect(r.blocks).toBe(3);
    expect(r.meanDifference).toBeCloseTo(-0.05, 15);
    // Block residual sums: w1 -0.2 - 2(-0.05) = -0.1; w2 0.25; w3 -0.15.
    const ss = 0.01 + 0.0625 + 0.0225;
    expect(r.standardError).toBeCloseTo(Math.sqrt((ss * 3) / 2) / 4, 12);
  });

  it('is invariant to the order of pairs', () => {
    const pairs = Array.from({ length: 30 }, (_, i) => ({
      block: `b${i % 4}`,
      lossA: Math.sin(i) + 2,
      lossB: Math.cos(i) + 2,
    }));
    expect(comparePaired([...pairs].reverse())).toEqual(comparePaired(pairs));
  });
});

describe('weekBlock', () => {
  it('groups a Monday-to-Sunday week together', () => {
    const monday = Date.UTC(2024, 7, 12, 10);
    const sunday = Date.UTC(2024, 7, 18, 22);
    const nextMonday = Date.UTC(2024, 7, 19, 1);
    expect(weekBlock(monday)).toBe(weekBlock(sunday));
    expect(weekBlock(nextMonday)).not.toBe(weekBlock(monday));
  });
});
