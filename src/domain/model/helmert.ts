/**
 * Orthonormal Helmert basis Q (N x (N-1), row-major) with Q^T Q = I and 1^T Q = 0.
 * Strengths alpha = Q z sum to zero by construction, and an isotropic penalty on z keeps the
 * Euclidean norm of the centred strengths (spec section 4.3).
 *
 * Column k (0-based, k = 0..N-2) is the normalized contrast between the first k+1 teams and
 * team k+1: entries 1/sqrt((k+1)(k+2)) for rows 0..k, -(k+1)/sqrt((k+1)(k+2)) for row k+1.
 */
export interface HelmertBasis {
  readonly teams: number;
  readonly columns: number;
  readonly q: Float64Array;
}

export function helmertBasis(teams: number): HelmertBasis {
  if (!Number.isInteger(teams) || teams < 2) {
    throw new RangeError('A Helmert basis needs at least two teams.');
  }
  const columns = teams - 1;
  const q = new Float64Array(teams * columns);
  for (let k = 0; k < columns; k += 1) {
    const norm = Math.sqrt((k + 1) * (k + 2));
    for (let i = 0; i <= k; i += 1) {
      q[i * columns + k] = 1 / norm;
    }
    q[(k + 1) * columns + k] = -(k + 1) / norm;
  }
  return { teams, columns, q };
}

/** alpha = Q z. */
export function expand(
  basis: HelmertBasis,
  z: ArrayLike<number>,
): Float64Array {
  const out = new Float64Array(basis.teams);
  for (let i = 0; i < basis.teams; i += 1) {
    let s = 0;
    for (let k = 0; k < basis.columns; k += 1) {
      s += basis.q[i * basis.columns + k] * z[k];
    }
    out[i] = s;
  }
  return out;
}

/** z = Q^T alpha (projection of a team-space vector, e.g. a centred prior). */
export function project(
  basis: HelmertBasis,
  alpha: ArrayLike<number>,
): Float64Array {
  const out = new Float64Array(basis.columns);
  for (let k = 0; k < basis.columns; k += 1) {
    let s = 0;
    for (let i = 0; i < basis.teams; i += 1) {
      s += basis.q[i * basis.columns + k] * alpha[i];
    }
    out[k] = s;
  }
  return out;
}
