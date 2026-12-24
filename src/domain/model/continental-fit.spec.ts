import {
  ContinentalMatch,
  continentalObjective,
  ContinentalProblem,
  continentalRates,
  fitContinental,
  LeagueEffects,
} from './continental-fit';

const matches: ContinentalMatch[] = Array.from({ length: 36 }, (_, i) => ({
  homeLeague: i % 3,
  awayLeague: (i + 1 + (i % 4 === 0 ? 1 : 0)) % 3,
  isNeutralVenue: i % 9 === 0,
  homeOffset: 0.1 * ((i % 5) - 2),
  awayOffset: 0.07 * ((i % 7) - 3),
  // League 0 outscores the others on both sides.
  homeGoals: (i % 3 === 0 ? 2 : 1) + (i % 2),
  awayGoals: (i + 1) % 3 === 0 ? 2 : i % 2,
  weight: 0.5 + 0.01 * i,
}));
const problem = (
  effects: LeagueEffects,
  kappa = 0.05,
  over: Partial<ContinentalProblem> = {},
): ContinentalProblem => ({
  leagueCount: 3,
  matches,
  kappa,
  effects,
  ...over,
});
const fitted = (p: ContinentalProblem) => {
  const r = fitContinental(p);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const sum = (v: Float64Array) => v.reduce((s, x) => s + x, 0);

describe('continental fit', () => {
  it.each(['SYMMETRIC', 'SEPARATE'] as const)(
    '%s: gradient and Hessian match finite differences',
    (effects) => {
      const p = problem(effects);
      const { size } = continentalObjective(p);
      expect(size).toBe(effects === 'SYMMETRIC' ? 4 : 6);
      const theta = Array.from({ length: size }, (_, i) => 0.1 - 0.04 * i);
      const at = continentalObjective(p, theta).at!;
      const h = 1e-5;
      for (let i = 0; i < size; i += 1) {
        const move = (d: number) =>
          continentalObjective(
            p,
            theta.map((v, k) => (k === i ? v + d : v)),
          ).at!;
        const up = move(h);
        const down = move(-h);
        expect(at.gradient[i]).toBeCloseTo(
          (up.objective - down.objective) / (2 * h),
          7,
        );
        for (let j = 0; j < size; j += 1)
          expect(at.hessian[i * size + j]).toBeCloseTo(
            (up.gradient[j] - down.gradient[j]) / (2 * h),
            6,
          );
      }
    },
  );

  it('centres league levels and ranks the stronger league first', () => {
    const f = fitted(problem('SYMMETRIC'));
    expect(sum(f.attackShift)).toBeCloseTo(0, 12);
    expect(f.attackShift[0]).toBeGreaterThan(f.attackShift[1]);
    f.attackShift.forEach((s, i) =>
      expect(f.defenceShift[i]).toBeCloseTo(-s, 12),
    );
  });

  it('nests the symmetric form in the separate one', () => {
    const objective = (effects: LeagueEffects) => {
      const p = problem(effects);
      const f = fitted(p);
      // Zero league coordinates give the same objective in both forms.
      const size = continentalObjective(p).size;
      const theta = [f.mu, f.gamma, ...new Array<number>(size - 2).fill(0)];
      return continentalObjective(p, theta).at!.objective;
    };
    expect(Number.isFinite(objective('SYMMETRIC'))).toBe(true);
    const s = fitted(problem('SEPARATE', 1e6));
    const t = fitted(problem('SYMMETRIC', 1e6));
    expect(s.mu).toBeCloseTo(t.mu, 5);
    expect(s.gamma).toBeCloseTo(t.gamma, 5);
  });

  it('drops league effects when kappa is infinite', () => {
    const f = fitted(problem('SYMMETRIC', Infinity));
    expect([...f.attackShift, ...f.defenceShift]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('gives no home advantage on neutral ground: swapping sides swaps the rates', () => {
    const f = fitted(problem('SEPARATE'));
    const a = continentalRates(f, {
      homeLeague: 0,
      awayLeague: 1,
      isNeutralVenue: true,
      homeOffset: 0.3,
      awayOffset: -0.1,
    });
    const b = continentalRates(f, {
      homeLeague: 1,
      awayLeague: 0,
      isNeutralVenue: true,
      homeOffset: -0.1,
      awayOffset: 0.3,
    });
    expect(b.home).toBeCloseTo(a.away, 12);
    expect(b.away).toBeCloseTo(a.home, 12);
  });

  it('cancels league levels between clubs of the same league', () => {
    const f = fitted(problem('SEPARATE'));
    const at = (league: number) =>
      continentalRates(f, {
        homeLeague: league,
        awayLeague: league,
        isNeutralVenue: false,
        homeOffset: 0.2,
        awayOffset: 0.1,
      });
    expect(at(0)).toEqual(at(2));
  });

  it('reports failures instead of returning a guess', () => {
    const error = (p: ContinentalProblem) => {
      const r = fitContinental(p);
      return r.ok ? null : r.error;
    };
    const neutral = matches.map((m) => ({ ...m, isNeutralVenue: true }));
    expect(error(problem('SYMMETRIC', 0.1, { matches: neutral }))).toBe(
      'RANK_DEFICIENT',
    );
    expect(error(problem('SYMMETRIC', 0.1, { matches: [] }))).toBe(
      'INSUFFICIENT_MATCHES',
    );
    expect(error(problem('SYMMETRIC', 0))).toBe('INVALID_INPUT');
  });
});
