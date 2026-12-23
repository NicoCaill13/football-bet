import { blendStrengths } from './dual-temporal';
import { expectedGoals, PoissonStrengths } from './poisson-fit';

const fit = (
  mu: number,
  gamma: number,
  a: number[],
  d: number[],
): PoissonStrengths => ({
  mu,
  gamma,
  attack: Float64Array.from(a),
  defence: Float64Array.from(d),
});
const long = fit(0.2, 0.25, [0.3, -0.1, -0.2], [-0.2, 0.05, 0.15]);
const short = fit(0.1, 0.35, [0.1, 0.2, -0.3], [0.1, -0.3, 0.2]);

describe('blendStrengths', () => {
  it('eta = 0 is exactly the long fit (champion reference)', () => {
    expect(blendStrengths(long, short, 0)).toBe(long);
  });

  it('eta = 1 is exactly the short fit', () => {
    const b = blendStrengths(long, short, 1);
    expect(b.mu).toBe(short.mu);
    expect([...b.attack]).toEqual([...short.attack]);
  });

  it('blends every log-linear parameter linearly and keeps the sum-to-zero constraint', () => {
    const b = blendStrengths(long, short, 0.3);
    expect(b.mu).toBeCloseTo(0.7 * 0.2 + 0.3 * 0.1, 15);
    expect(b.gamma).toBeCloseTo(0.7 * 0.25 + 0.3 * 0.35, 15);
    expect(b.attack[1]).toBeCloseTo(0.7 * -0.1 + 0.3 * 0.2, 15);
    expect(b.attack.reduce((s, v) => s + v, 0)).toBeCloseTo(0, 15);
    expect(b.defence.reduce((s, v) => s + v, 0)).toBeCloseTo(0, 15);
  });

  it('log-rates are the blend of the two log-rates', () => {
    const eta = 0.4;
    const b = expectedGoals(blendStrengths(long, short, eta), 0, 2);
    const l = expectedGoals(long, 0, 2);
    const s = expectedGoals(short, 0, 2);
    expect(Math.log(b.home)).toBeCloseTo(
      (1 - eta) * Math.log(l.home) + eta * Math.log(s.home),
      14,
    );
    expect(Math.log(b.away)).toBeCloseTo(
      (1 - eta) * Math.log(l.away) + eta * Math.log(s.away),
      14,
    );
  });

  it('rejects eta outside [0, 1] and mismatched team lists', () => {
    expect(() => blendStrengths(long, short, -0.1)).toThrow();
    expect(() => blendStrengths(long, short, 1.1)).toThrow();
    expect(() =>
      blendStrengths(long, fit(0, 0, [0, 0], [0, 0]), 0.5),
    ).toThrow();
  });
});
