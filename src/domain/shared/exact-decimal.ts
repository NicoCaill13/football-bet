/**
 * Exact decimal fractions for decisions (spec 10.4, Precision): a number is read through its
 * round-trip representation Number.toString(), including scientific notation (1e-7, 2.5e+21),
 * and compared by cross-multiplication of BigInt fractions. No floating-point rounding is
 * involved in a decision.
 */
export interface Fraction {
  readonly numerator: bigint;
  /** Always > 0. */
  readonly denominator: bigint;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/;

export function fractionOf(value: number): Fraction {
  if (!Number.isFinite(value))
    throw new Error('Non-finite value has no exact decimal form.');
  const m = DECIMAL.exec(value.toString());
  if (!m)
    throw new Error(`Unexpected number representation: ${value.toString()}`);
  const [, sign, intPart, fracPart = '', exp = '0'] = m;
  const digits = BigInt(`${intPart}${fracPart}`);
  const scale = BigInt(fracPart.length) - BigInt(exp);
  const signed = sign === '-' ? -digits : digits;
  return scale >= 0n
    ? { numerator: signed, denominator: 10n ** scale }
    : { numerator: signed * 10n ** -scale, denominator: 1n };
}

export const fraction = (numerator: bigint, denominator: bigint): Fraction => {
  if (denominator === 0n) throw new Error('Zero denominator.');
  return denominator < 0n
    ? { numerator: -numerator, denominator: -denominator }
    : { numerator, denominator };
};

export const add = (a: Fraction, b: Fraction): Fraction =>
  fraction(
    a.numerator * b.denominator + b.numerator * a.denominator,
    a.denominator * b.denominator,
  );

export const multiply = (a: Fraction, b: Fraction): Fraction =>
  fraction(a.numerator * b.numerator, a.denominator * b.denominator);

/** Sign of a - b. */
export function compare(a: Fraction, b: Fraction): -1 | 0 | 1 {
  const l = a.numerator * b.denominator;
  const r = b.numerator * a.denominator;
  return l < r ? -1 : l > r ? 1 : 0;
}

/** Floor and ceiling of a fraction, exact (integer division directed by sign). */
export function floorOf(a: Fraction): bigint {
  const q = a.numerator / a.denominator;
  return a.numerator < 0n && q * a.denominator !== a.numerator ? q - 1n : q;
}

export function ceilOf(a: Fraction): bigint {
  const q = a.numerator / a.denominator;
  return a.numerator > 0n && q * a.denominator !== a.numerator ? q + 1n : q;
}

export const ONE: Fraction = { numerator: 1n, denominator: 1n };
