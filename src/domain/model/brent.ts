/**
 * Brent's bounded scalar maximization (golden section + parabolic interpolation) on [lo, hi].
 * Deterministic; tolerances are versioned with the caller. Used for the Dixon-Coles rho.
 */
export const BRENT_VERSION = 'brent-bounded-v1';

export interface BrentSettings {
  /** Absolute tolerance on the argument. */
  readonly tolerance: number;
  readonly maxIterations: number;
}

export const DEFAULT_BRENT_SETTINGS: BrentSettings = Object.freeze({
  tolerance: 1e-10,
  maxIterations: 200,
});

export interface BrentResult {
  readonly x: number;
  readonly value: number;
  readonly iterations: number;
  readonly converged: boolean;
}

const GOLDEN = 0.5 * (3 - Math.sqrt(5));

export function maximizeBounded(
  f: (x: number) => number,
  lo: number,
  hi: number,
  settings: BrentSettings = DEFAULT_BRENT_SETTINGS,
): BrentResult {
  if (!(lo < hi) || !Number.isFinite(lo) || !Number.isFinite(hi)) {
    throw new RangeError('Brent requires a finite non-empty interval.');
  }
  const g = (x: number): number => -f(x);
  let a = lo;
  let b = hi;
  let x = a + GOLDEN * (b - a);
  let w = x;
  let v = x;
  let fx = g(x);
  let fw = fx;
  let fv = fx;
  let d = 0;
  let e = 0;
  for (let iter = 1; iter <= settings.maxIterations; iter += 1) {
    const m = 0.5 * (a + b);
    const tol1 = settings.tolerance + 1e-12 * Math.abs(x);
    const tol2 = 2 * tol1;
    if (Math.abs(x - m) <= tol2 - 0.5 * (b - a)) {
      return { x, value: -fx, iterations: iter - 1, converged: true };
    }
    let useGolden = true;
    if (Math.abs(e) > tol1) {
      const r = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fw);
      let p = (x - v) * q - (x - w) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      const eTemp = e;
      e = d;
      if (
        Math.abs(p) < Math.abs(0.5 * q * eTemp) &&
        p > q * (a - x) &&
        p < q * (b - x)
      ) {
        d = p / q;
        const u = x + d;
        if (u - a < tol2 || b - u < tol2) d = x < m ? tol1 : -tol1;
        useGolden = false;
      }
    }
    if (useGolden) {
      e = x < m ? b - x : a - x;
      d = GOLDEN * e;
    }
    const u = Math.abs(d) >= tol1 ? x + d : x + (d > 0 ? tol1 : -tol1);
    const fu = g(u);
    if (fu <= fx) {
      if (u < x) b = x;
      else a = x;
      v = w;
      fv = fw;
      w = x;
      fw = fx;
      x = u;
      fx = fu;
    } else {
      if (u < x) a = u;
      else b = u;
      if (fu <= fw || w === x) {
        v = w;
        fv = fw;
        w = u;
        fw = fu;
      } else if (fu <= fv || v === x || v === w) {
        v = u;
        fv = fu;
      }
    }
  }
  return {
    x,
    value: -fx,
    iterations: settings.maxIterations,
    converged: false,
  };
}
