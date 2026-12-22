import { expand, helmertBasis, project } from './helmert';
import { cholesky, choleskySolve } from './linear-algebra';

describe('helmertBasis', () => {
  it.each([2, 3, 5, 20, 41])(
    'is orthonormal with zero column sums for N=%i',
    (n) => {
      const { q, columns } = helmertBasis(n);
      for (let a = 0; a < columns; a += 1) {
        let colSum = 0;
        for (let i = 0; i < n; i += 1) colSum += q[i * columns + a];
        expect(Math.abs(colSum)).toBeLessThan(1e-14);
        for (let b = 0; b < columns; b += 1) {
          let s = 0;
          for (let i = 0; i < n; i += 1) {
            s += q[i * columns + a] * q[i * columns + b];
          }
          expect(Math.abs(s - (a === b ? 1 : 0))).toBeLessThan(1e-14);
        }
      }
    },
  );

  it('round-trips centred vectors and keeps their norm', () => {
    const basis = helmertBasis(4);
    const alpha = [0.3, -0.1, -0.5, 0.3];
    const z = project(basis, alpha);
    const back = expand(basis, z);
    alpha.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 14));
    const norm2 = (v: ArrayLike<number>) =>
      Array.from(v).reduce((s, x) => s + x * x, 0);
    expect(norm2(z)).toBeCloseTo(norm2(alpha), 14);
  });

  it('rejects fewer than two teams', () => {
    expect(() => helmertBasis(1)).toThrow(RangeError);
  });
});

describe('cholesky', () => {
  it('solves a symmetric positive definite system', () => {
    const a = {
      n: 3,
      data: Float64Array.from([4, 2, 0.4, 2, 5, 1, 0.4, 1, 3]),
    };
    const l = cholesky(a);
    expect(l).not.toBeNull();
    const x = choleskySolve(l as Float64Array, 3, Float64Array.from([1, 2, 3]));
    for (let i = 0; i < 3; i += 1) {
      let s = 0;
      for (let j = 0; j < 3; j += 1) s += a.data[i * 3 + j] * x[j];
      expect(s).toBeCloseTo([1, 2, 3][i], 12);
    }
  });

  it('rejects a singular or indefinite matrix', () => {
    expect(
      cholesky({ n: 2, data: Float64Array.from([1, 1, 1, 1]) }),
    ).toBeNull();
    expect(
      cholesky({ n: 2, data: Float64Array.from([1, 2, 2, 1]) }),
    ).toBeNull();
  });
});
