import {
  ceilOf,
  compare,
  floorOf,
  fraction,
  fractionOf,
} from './exact-decimal';

describe('exact decimal fractions', () => {
  it('reads Number.toString(), including scientific notation', () => {
    expect(fractionOf(0.52)).toEqual({ numerator: 52n, denominator: 100n });
    expect(fractionOf(2.18)).toEqual({ numerator: 218n, denominator: 100n });
    expect(fractionOf(1e-7)).toEqual({
      numerator: 1n,
      denominator: 10_000_000n,
    });
    expect(fractionOf(2.5e-8)).toEqual({
      numerator: 25n,
      denominator: 1_000_000_000n,
    });
    expect(fractionOf(1.2e21)).toEqual({
      numerator: 1_200_000_000_000_000_000_000n,
      denominator: 1n,
    });
    expect(fractionOf(-0.5)).toEqual({ numerator: -5n, denominator: 10n });
    expect(() => fractionOf(NaN)).toThrow();
  });

  it('keeps the decimal value that floats lose (0.1 + 0.2 vs 0.3)', () => {
    const sum = fraction(
      fractionOf(0.1).numerator * 10n + fractionOf(0.2).numerator * 10n,
      100n,
    );
    expect(compare(sum, fractionOf(0.3))).toBe(0);
  });

  it('floors and ceils exactly, for both signs', () => {
    expect(floorOf(fraction(7n, 2n))).toBe(3n);
    expect(ceilOf(fraction(7n, 2n))).toBe(4n);
    expect(floorOf(fraction(-7n, 2n))).toBe(-4n);
    expect(ceilOf(fraction(-7n, 2n))).toBe(-3n);
    expect(ceilOf(fraction(8n, 2n))).toBe(4n);
  });
});
