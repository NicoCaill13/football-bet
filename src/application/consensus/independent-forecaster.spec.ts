import { league, match, day } from '../../../test/support/synthetic-world';
import * as dixonColesModel from '../../domain/model/dixon-coles';
import { MarketProbabilities } from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { err } from '../../domain/shared/result';
import {
  CONSENSUS_INDEPENDENT_SETTINGS as SETTINGS,
  ConsensusSettings,
} from './consensus-settings';
import {
  combineMembers,
  createIndependentForecaster,
} from './independent-forecaster';

jest.mock('../../domain/model/dixon-coles', () => ({
  ...jest.requireActual<typeof dixonColesModel>(
    '../../domain/model/dixon-coles',
  ),
}));

const CLUBS = ['a', 'b', 'c', 'd', 'e', 'f'];
const KICKOFF = day(2026, 22);
const T = (KICKOFF - 600_000) as Instant;
const target = match('target', 2026, 'a', 'b', KICKOFF, null);
const records = [
  ...league('L1', 2024, CLUBS),
  ...league('L1', 2025, CLUBS),
  ...league('L1', 2026, CLUBS),
  target,
];

const run = (
  settings: ConsensusSettings = SETTINGS,
  data = records,
  of = target,
) =>
  createIndependentForecaster({
    records: data,
    mode: 'ESTIMATED_SIMULATION',
    settings,
  })(of, T);

const poisson: MarketProbabilities = {
  homeWin: 0.5,
  draw: 0.27,
  awayWin: 0.23,
  over25: 0.52,
  under25: 0.48,
  bttsYes: 0.55,
  bttsNo: 0.45,
};
const dixonColes: MarketProbabilities = {
  homeWin: 0.49,
  draw: 0.29,
  awayWin: 0.22,
  over25: 0.5,
  under25: 0.5,
  bttsYes: 0.53,
  bttsNo: 0.47,
};
const elo = { homeWin: 0.44, draw: 0.28, awayWin: 0.28 };

/** Written out from the published formula: q_k proportional to p_k^a * exp(b_k), b_0 = 0. */
function expected(p: readonly number[], [a, ...b]: readonly number[]) {
  const u = p.map((x, k) => x ** a * Math.exp(k === 0 ? 0 : b[k - 1]));
  const sum = u.reduce((x, y) => x + y, 0);
  return u.map((x) => x / sum);
}

describe('combineMembers', () => {
  it('mixes with the frozen weights, then calibrates, market by market', () => {
    const q = combineMembers(SETTINGS, poisson, dixonColes, elo);
    const { matchResult: r, overUnder25: o, btts: b } = SETTINGS;
    const w = r.weights as { DIXON_COLES: number; ELO: number };
    const mixed = (['homeWin', 'draw', 'awayWin'] as const).map(
      (k) => w.DIXON_COLES * dixonColes[k] + w.ELO * elo[k],
    );
    const close = (got: number[], want: number[]) =>
      got.forEach((x, i) => expect(x).toBeCloseTo(want[i], 12));
    close([q.homeWin, q.draw, q.awayWin], expected(mixed, r.calibration));
    close([q.over25, q.under25], expected([0.51, 0.49], o.calibration));
    close([q.bttsYes, q.bttsNo], expected([0.53, 0.47], b.calibration));
  });
});

describe('createIndependentForecaster', () => {
  it('gives a distribution on each market', () => {
    const p = run();
    if (typeof p === 'string') throw new Error(p);
    expect(p.homeWin + p.draw + p.awayWin).toBeCloseTo(1, 12);
    expect(p.over25 + p.under25).toBeCloseTo(1, 12);
    expect(p.bttsYes + p.bttsNo).toBeCloseTo(1, 12);
  });

  it('ignores results that become available after the decision', () => {
    const early = records.filter(
      (r) => r.result === null || r.result.availableAt <= T,
    );
    const future = records.filter((r) => !early.includes(r));
    expect(future.length).toBeGreaterThan(0);
    const changed = records.map((r) =>
      future.includes(r)
        ? { ...r, result: { ...r.result!, homeGoals: 9, awayGoals: 0 } }
        : r,
    );
    expect(run(SETTINGS, changed)).toEqual(run());
  });

  it('replays Elo in match order in production, whatever the collection order', () => {
    const production = (order: (i: number, n: number) => number) =>
      createIndependentForecaster({
        records: records.map((r, i) => ({
          ...r,
          schedule: { ...r.schedule, collectedAt: day(2020, 0) },
          result: r.result && {
            ...r.result,
            collectedAt: (T - 1000 * (1 + order(i, records.length))) as Instant,
          },
        })),
        mode: 'PRODUCTION',
        settings: SETTINGS,
      })(target, T);
    const simulated = run() as MarketProbabilities;
    const close = Object.fromEntries(
      Object.entries(simulated).map(([k, v]) => [k, expect.closeTo(v, 12)]),
    );
    expect(Object.keys(close)).toHaveLength(7);
    expect(production((i) => i)).toEqual(close);
    expect(production((i, n) => n - i)).toEqual(close);
    expect(production((i) => (i * 7) % 11)).toEqual(close);
  });

  it('ignores in production what was collected after the decision', () => {
    const played = records.filter((r) => r.result && r.result.availableAt < T);
    const last = played[played.length - 1];
    const withLast = (goals: number, collectedAt: number) =>
      createIndependentForecaster({
        records: records.map((r) => ({
          ...r,
          schedule: { ...r.schedule, collectedAt: day(2020, 0) },
          result: r.result && {
            ...r.result,
            collectedAt: (r === last ? collectedAt : T - 1000) as Instant,
            homeGoals: r === last ? goals : r.result.homeGoals,
          },
        })),
        mode: 'PRODUCTION',
        settings: SETTINGS,
      })(target, T);
    expect(withLast(9, T + 1)).toEqual(withLast(0, T + 1));
    expect(withLast(9, T - 1)).not.toEqual(withLast(0, T - 1));
  });

  it('gives no forecast below the minimum effective sample', () => {
    expect(run({ ...SETTINGS, minimumEffectiveSampleSize: 1e6 })).toBe(
      'INSUFFICIENT_EFFECTIVE_SAMPLE',
    );
  });

  it('never replaces a failed Dixon-Coles by Poisson', () => {
    const estimate = jest
      .spyOn(dixonColesModel, 'estimateRho')
      .mockReturnValue(err('NOT_CONVERGED'));
    expect(run()).toBe('DIXON_COLES_UNAVAILABLE');
    estimate.mockRestore();
  });

  it('gives no forecast when the Elo calibration is missing', () => {
    const goalsOnly = records.map((r) => ({ ...r, eligibleForRating: false }));
    expect(run(SETTINGS, goalsOnly)).toBe(
      'ELO_CALIBRATION_MISSING_OUTCOME_CLASS',
    );
  });
});
