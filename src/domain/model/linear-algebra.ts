/**
 * Minimal dense linear algebra on Float64Array (row-major), sized for per-league fits
 * (about 40 parameters). Deterministic: fixed loop order, no parallelism.
 */
export const PIVOT_RELATIVE_TOLERANCE = 1e-12;

export interface SquareMatrix {
  readonly n: number;
  readonly data: Float64Array;
}

/**
 * Cholesky factorization A = L L^T of a symmetric matrix. Returns null when A is not
 * (numerically) positive definite, which signals a rank-deficient, non-strictly-convex problem.
 */
export function cholesky(a: SquareMatrix): Float64Array | null {
  const { n, data } = a;
  const l = new Float64Array(n * n);
  let scale = 0;
  for (let j = 0; j < n; j += 1)
    scale = Math.max(scale, Math.abs(data[j * n + j]));
  // Relative pivot floor: a pivot below it means a (numerically) flat direction.
  const floor = scale * PIVOT_RELATIVE_TOLERANCE;
  for (let j = 0; j < n; j += 1) {
    let diag = data[j * n + j];
    for (let k = 0; k < j; k += 1) {
      diag -= l[j * n + k] * l[j * n + k];
    }
    if (!(diag > floor) || !Number.isFinite(diag)) {
      return null;
    }
    const ljj = Math.sqrt(diag);
    l[j * n + j] = ljj;
    for (let i = j + 1; i < n; i += 1) {
      let s = data[i * n + j];
      for (let k = 0; k < j; k += 1) {
        s -= l[i * n + k] * l[j * n + k];
      }
      l[i * n + j] = s / ljj;
    }
  }
  return l;
}

/** Solves L L^T x = b given the Cholesky factor L. */
export function choleskySolve(
  l: Float64Array,
  n: number,
  b: Float64Array,
): Float64Array {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let s = b[i];
    for (let k = 0; k < i; k += 1) s -= l[i * n + k] * y[k];
    y[i] = s / l[i * n + i];
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let s = y[i];
    for (let k = i + 1; k < n; k += 1) s -= l[k * n + i] * x[k];
    x[i] = s / l[i * n + i];
  }
  return x;
}

export function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

export function maxAbs(a: Float64Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i += 1) {
    const v = Math.abs(a[i]);
    if (v > m || Number.isNaN(v)) m = v;
  }
  return m;
}
