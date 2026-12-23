import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  FitMatch,
  FitProblem,
  fitPoisson,
  PoissonFit,
  poissonObjective,
} from './poisson-fit';

/** Deterministic pseudo-random generator for test data only (no Math.random in tests). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function samplePoisson(rand: () => number, lambda: number): number {
  const l = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k += 1;
    p *= rand();
  } while (p > l);
  return k - 1;
}

/** Double round robin with synthetic goals from known strengths, decaying weights. */
function syntheticProblem(
  teams: number,
  rounds: number,
  seed: number,
): FitMatch[] {
  const rand = lcg(seed);
  const attack = Array.from({ length: teams }, () => rand() - 0.5);
  const defence = Array.from({ length: teams }, () => rand() - 0.5);
  const matches: FitMatch[] = [];
  let age = 0;
  for (let r = 0; r < rounds; r += 1) {
    for (let h = 0; h < teams; h += 1) {
      for (let a = 0; a < teams; a += 1) {
        if (h === a) continue;
        const lh = Math.exp(0.1 + 0.25 + attack[h] + defence[a]);
        const la = Math.exp(0.1 + attack[a] + defence[h]);
        matches.push({
          home: h,
          away: a,
          homeGoals: samplePoisson(rand, lh),
          awayGoals: samplePoisson(rand, la),
          weight: Math.exp(-0.0019 * age),
        });
        age += 3;
      }
    }
  }
  return matches;
}

function unwrap(r: ReturnType<typeof fitPoisson>): PoissonFit {
  if (!r.ok) throw new Error(`fit failed: ${r.error}`);
  return r.value;
}

describe('fitPoisson: analytic case', () => {
  it('recovers mu = ln(away mean), gamma = ln(home/away), zero strengths', () => {
    const matches: FitMatch[] = [];
    for (let h = 0; h < 4; h += 1) {
      for (let a = 0; a < 4; a += 1) {
        if (h !== a) {
          matches.push({
            home: h,
            away: a,
            homeGoals: 2,
            awayGoals: 1,
            weight: 1,
          });
        }
      }
    }
    for (const nu of [0, 0.01]) {
      const fit = unwrap(fitPoisson({ teamCount: 4, matches, nu }));
      expect(fit.mu).toBeCloseTo(0, 10);
      expect(fit.gamma).toBeCloseTo(Math.log(2), 10);
      for (const v of [...fit.attack, ...fit.defence]) {
        expect(Math.abs(v)).toBeLessThan(1e-10);
      }
    }
  });
});

describe('fitPoisson: derivatives', () => {
  const problem: FitProblem = {
    teamCount: 5,
    matches: syntheticProblem(5, 2, 7),
    nu: 0.05,
    // Non-zero prior, as required for the finite-difference check.
    priorAttack: [0.2, -0.1, 0.05, 0.3, -0.15],
    priorDefence: [-0.1, 0.2, 0.0, -0.05, 0.12],
  };
  const p = 2 + 2 * 4;
  const rand = lcg(11);
  const theta = Array.from({ length: p }, () => (rand() - 0.5) * 0.6);
  const h = 1e-6;

  it('analytic gradient matches central finite differences', () => {
    const at = poissonObjective(problem, theta);
    expect(at).not.toBeNull();
    for (let i = 0; i < p; i += 1) {
      const plus = [...theta];
      const minus = [...theta];
      plus[i] += h;
      minus[i] -= h;
      const fd =
        ((poissonObjective(problem, plus)?.objective ?? NaN) -
          (poissonObjective(problem, minus)?.objective ?? NaN)) /
        (2 * h);
      expect(Math.abs(fd - (at?.gradient[i] ?? NaN))).toBeLessThan(1e-7);
    }
  });

  it('analytic Hessian matches finite differences of the gradient', () => {
    const at = poissonObjective(problem, theta);
    for (let j = 0; j < p; j += 1) {
      const plus = [...theta];
      const minus = [...theta];
      plus[j] += h;
      minus[j] -= h;
      const gp = poissonObjective(problem, plus)?.gradient;
      const gm = poissonObjective(problem, minus)?.gradient;
      for (let i = 0; i < p; i += 1) {
        const fd = ((gp?.[i] ?? NaN) - (gm?.[i] ?? NaN)) / (2 * h);
        expect(Math.abs(fd - (at?.hessian[i * p + j] ?? NaN))).toBeLessThan(
          1e-6,
        );
      }
    }
  });

  it('converges to a stationary point with the prior pulling strengths', () => {
    const fit = unwrap(fitPoisson(problem));
    expect(fit.diagnostics.gradientMaxAbs).toBeLessThanOrEqual(
      DEFAULT_SOLVER_SETTINGS.gradientTolerance,
    );
    expect(fit.diagnostics.iterations).toBeLessThan(30);
    const sum = (v: Float64Array) => v.reduce((s, x) => s + x, 0);
    expect(Math.abs(sum(fit.attack))).toBeLessThan(1e-12);
    expect(Math.abs(sum(fit.defence))).toBeLessThan(1e-12);
  });
});

/**
 * Independent oracle: projected gradient descent on centred team-space parameters
 * (different coordinates and algorithm from the Helmert / Newton solver).
 */
function oracleFit(problem: FitProblem): {
  mu: number;
  gamma: number;
  attack: number[];
  defence: number[];
} {
  const n = problem.teamCount;
  const S = problem.matches.reduce((s, m) => s + m.weight, 0);
  let mu = 0;
  let gamma = 0;
  let attack = new Array<number>(n).fill(0);
  let defence = new Array<number>(n).fill(0);
  const centre = (v: number[]) => {
    const m = v.reduce((s, x) => s + x, 0) / v.length;
    return v.map((x) => x - m);
  };
  const step = 0.2;
  for (let it = 0; it < 200000; it += 1) {
    let gmu = 0;
    let ggamma = 0;
    const ga = new Array<number>(n).fill(0);
    const gd = new Array<number>(n).fill(0);
    for (const m of problem.matches) {
      const lh = Math.exp(mu + gamma + attack[m.home] + defence[m.away]);
      const la = Math.exp(mu + attack[m.away] + defence[m.home]);
      const rh = (m.weight * (lh - m.homeGoals)) / S;
      const ra = (m.weight * (la - m.awayGoals)) / S;
      gmu += rh + ra;
      ggamma += rh;
      ga[m.home] += rh;
      gd[m.away] += rh;
      ga[m.away] += ra;
      gd[m.home] += ra;
    }
    for (let i = 0; i < n; i += 1) {
      ga[i] += 2 * problem.nu * attack[i];
      gd[i] += 2 * problem.nu * defence[i];
    }
    const pga = centre(ga);
    const pgd = centre(gd);
    const gmax = Math.max(
      Math.abs(gmu),
      Math.abs(ggamma),
      ...pga.map(Math.abs),
      ...pgd.map(Math.abs),
    );
    if (gmax < 1e-12) break;
    mu -= step * gmu;
    gamma -= step * ggamma;
    attack = centre(attack.map((x, i) => x - step * pga[i]));
    defence = centre(defence.map((x, i) => x - step * pgd[i]));
  }
  return { mu, gamma, attack, defence };
}

describe('fitPoisson: independent oracle', () => {
  it.each([
    [4, 2, 3, 0.01],
    [6, 1, 5, 0.001],
    [5, 3, 9, 0],
  ])(
    'agrees with projected gradient descent (teams=%i rounds=%i seed=%i nu=%f)',
    (teams, rounds, seed, nu) => {
      const problem: FitProblem = {
        teamCount: teams,
        matches: syntheticProblem(teams, rounds, seed),
        nu,
      };
      const fit = unwrap(fitPoisson(problem));
      const oracle = oracleFit(problem);
      expect(fit.mu).toBeCloseTo(oracle.mu, 7);
      expect(fit.gamma).toBeCloseTo(oracle.gamma, 7);
      oracle.attack.forEach((v, i) => expect(fit.attack[i]).toBeCloseTo(v, 7));
      oracle.defence.forEach((v, i) =>
        expect(fit.defence[i]).toBeCloseTo(v, 7),
      );
    },
  );
});

describe('fitPoisson: guards and determinism', () => {
  const base = syntheticProblem(4, 2, 21);

  it('refuses N_L <= 1', () => {
    expect(
      fitPoisson({ teamCount: 4, matches: base.slice(0, 1), nu: 0.01 }),
    ).toEqual({
      ok: false,
      error: 'INSUFFICIENT_MATCHES',
    });
    expect(fitPoisson({ teamCount: 4, matches: [], nu: 0.01 })).toEqual({
      ok: false,
      error: 'INSUFFICIENT_MATCHES',
    });
  });

  it('rejects invalid input instead of guessing', () => {
    const bad = (m: Partial<FitMatch>) =>
      fitPoisson({
        teamCount: 4,
        matches: [{ ...base[0], ...m }, base[1]],
        nu: 0.01,
      });
    expect(bad({ weight: 0 })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(bad({ weight: Infinity })).toEqual({
      ok: false,
      error: 'INVALID_INPUT',
    });
    // Bootstrap multiplicities raise weights above 1: accepted.
    expect(bad({ weight: 1.5 })).not.toEqual({
      ok: false,
      error: 'INVALID_INPUT',
    });
    expect(bad({ copies: 0 })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(bad({ copies: 1.5 })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(bad({ home: 9 })).toEqual({ ok: false, error: 'INVALID_INPUT' });
    expect(bad({ away: base[0].home })).toEqual({
      ok: false,
      error: 'INVALID_INPUT',
    });
    expect(bad({ homeGoals: -1 })).toEqual({
      ok: false,
      error: 'INVALID_INPUT',
    });
    expect(fitPoisson({ teamCount: 1, matches: base, nu: 0 })).toEqual({
      ok: false,
      error: 'TOO_FEW_TEAMS',
    });
  });

  it('reports rank deficiency for disconnected groups without penalty', () => {
    const matches: FitMatch[] = [
      { home: 0, away: 1, homeGoals: 1, awayGoals: 0, weight: 1 },
      { home: 1, away: 0, homeGoals: 2, awayGoals: 1, weight: 1 },
      { home: 2, away: 3, homeGoals: 0, awayGoals: 1, weight: 1 },
      { home: 3, away: 2, homeGoals: 1, awayGoals: 1, weight: 1 },
    ];
    expect(fitPoisson({ teamCount: 4, matches, nu: 0 })).toEqual({
      ok: false,
      error: 'RANK_DEFICIENT',
    });
    expect(fitPoisson({ teamCount: 4, matches, nu: 0.01 }).ok).toBe(true);
  });

  it('refuses a goalless history', () => {
    const matches = base.map((m) => ({ ...m, homeGoals: 0, awayGoals: 0 }));
    expect(fitPoisson({ teamCount: 4, matches, nu: 0.01 })).toEqual({
      ok: false,
      error: 'NO_GOALS',
    });
  });

  it('puts a team without matches on the neutral prior', () => {
    const fit = unwrap(fitPoisson({ teamCount: 5, matches: base, nu: 0.01 }));
    expect(fit.diagnostics.effectiveMatches[4]).toBe(0);
    // Centred strengths: the unseen team sits at minus the mean of the others (sum to zero).
    expect(Number.isFinite(fit.attack[4])).toBe(true);
  });

  it('counts bootstrap copies in N_eff: k copies of weight w, not one match of weight k w', () => {
    // Team 0 plays matches of weights 1 and 0.5; duplicating the first (k = 2) is three copies.
    const matches: FitMatch[] = base.map((m, i) =>
      i === 0 ? { ...m, weight: 2, copies: 2 } : m,
    );
    const fit = unwrap(fitPoisson({ teamCount: 4, matches, nu: 0.01 }));
    const plays = base
      .map((m, i) => ({ m, i }))
      .filter(({ m }) => m.home === 0 || m.away === 0);
    let sw = 0;
    let sw2 = 0;
    for (const { m, i } of plays) {
      const k = i === 0 ? 2 : 1;
      sw += k * m.weight;
      sw2 += k * m.weight * m.weight;
    }
    expect(fit.diagnostics.effectiveMatches[0]).toBeCloseTo(
      (sw * sw) / sw2,
      12,
    );
    // Same likelihood as a single row of weight 2: only N_eff differs.
    const merged = unwrap(
      fitPoisson({
        teamCount: 4,
        matches: base.map((m, i) => (i === 0 ? { ...m, weight: 2 } : m)),
        nu: 0.01,
      }),
    );
    expect(fit.mu).toBe(merged.mu);
    expect(fit.diagnostics.effectiveMatches[0]).toBeGreaterThan(
      merged.diagnostics.effectiveMatches[0],
    );
  });

  it('is bitwise deterministic for identical inputs', () => {
    const problem = { teamCount: 4, matches: base, nu: 0.01 };
    const a = unwrap(fitPoisson(problem));
    const b = unwrap(fitPoisson(problem));
    expect(a.mu).toBe(b.mu);
    expect(a.gamma).toBe(b.gamma);
    expect(Array.from(a.attack)).toEqual(Array.from(b.attack));
    expect(Array.from(a.defence)).toEqual(Array.from(b.defence));
    const g = expectedGoals(a, 0, 1);
    expect(g.home).toBeGreaterThan(0);
    expect(g.away).toBeGreaterThan(0);
  });

  it('is invariant to a common weight factor (anchoring of time decay)', () => {
    const scaled = base.map((m) => ({ ...m, weight: m.weight * 0.37 }));
    const a = unwrap(fitPoisson({ teamCount: 4, matches: base, nu: 0.01 }));
    const b = unwrap(fitPoisson({ teamCount: 4, matches: scaled, nu: 0.01 }));
    expect(b.mu).toBeCloseTo(a.mu, 10);
    expect(b.gamma).toBeCloseTo(a.gamma, 10);
    a.attack.forEach((v, i) => expect(b.attack[i]).toBeCloseTo(v, 10));
  });
});
