import { Instant, instantFromEpochMs } from '../shared/instant';
import { EloConfig, EloEvent, EloRunner, sortEloEvents } from './elo';
import {
  fitOrderedLogit,
  orderedLogitLikelihood,
  predictOrderedLogit,
  CalibrationPair,
} from './ordered-logit';

const at = (d: number, h = 0, m = 0): Instant =>
  instantFromEpochMs(Date.UTC(2024, 7, d, h, m));
const config: EloConfig = {
  initialRating: 1500,
  k: 20,
  homeAdvantage: 60,
  seasonRegression: 0.2,
};

const ev = (
  id: string,
  home: string,
  away: string,
  hg: number,
  ag: number,
  availableAt: Instant,
  season = '2024-2025',
): EloEvent => ({
  matchId: id,
  seasonLabel: season,
  homeTeamId: home,
  awayTeamId: away,
  homeGoals: hg,
  awayGoals: ag,
  availableAt,
  kickoffAt: availableAt,
});

describe('EloRunner', () => {
  it('orders results that became available together by kickoff', () => {
    const sync = at(20);
    const late = { ...ev('a', 'x', 'y', 1, 0, sync), kickoffAt: at(15) };
    const early = { ...ev('b', 'x', 'y', 0, 1, sync), kickoffAt: at(8) };
    expect(sortEloEvents([late, early]).map((e) => e.matchId)).toEqual([
      'b',
      'a',
    ]);
  });

  it('applies the spec update with HFA in the expectation only', () => {
    const r = new EloRunner(config, [ev('m1', 'A', 'B', 1, 0, at(1))]);
    r.advanceTo(at(2));
    const expectedHome = 1 / (1 + 10 ** (-60 / 400));
    const delta = 20 * (1 - expectedHome);
    expect(r.ratingFor('A', '2024-2025')).toBeCloseTo(1500 + delta, 12);
    expect(r.ratingFor('B', '2024-2025')).toBeCloseTo(1500 - delta, 12);
    // Calibration pair stores the pre-match difference without HFA.
    expect(r.pairs[0]).toMatchObject({ ratingDiff: 0, outcome: 'HOME' });
  });

  it('uses a result only once it is available (15:00 kickoff, 15:55 decision)', () => {
    const events = sortEloEvents([ev('early', 'A', 'B', 2, 0, at(10, 17, 30))]);
    const r = new EloRunner(config, events);
    r.advanceTo(at(10, 15, 55));
    expect(r.appliedCount).toBe(0);
    expect(r.ratingFor('A', '2024-2025')).toBe(1500);
    r.advanceTo(at(10, 17, 30));
    expect(r.appliedCount).toBe(1);
  });

  it('regresses ratings towards the initial rating once per elapsed season', () => {
    const r = new EloRunner({ ...config, k: 200 }, [
      ev('m1', 'A', 'B', 3, 0, at(1)),
    ]);
    r.advanceTo(at(2));
    const now = r.ratingFor('A', '2024-2025');
    expect(r.ratingFor('A', '2025-2026')).toBeCloseTo(
      1500 + (now - 1500) * 0.8,
      10,
    );
    expect(r.ratingFor('A', '2026-2027')).toBeCloseTo(
      1500 + (now - 1500) * 0.64,
      10,
    );
  });

  it('checkpoint equals a full recomputation', () => {
    const events = sortEloEvents(
      Array.from({ length: 60 }, (_, i) =>
        ev(
          `m${i}`,
          `T${i % 7}`,
          `T${(i * 3 + 1) % 7}`,
          i % 3,
          (i * 5) % 2,
          at(1 + (i % 25), i % 24),
        ),
      ).filter((e) => e.homeTeamId !== e.awayTeamId),
    );
    const incremental = new EloRunner(config, events);
    for (const d of [3, 8, 15, 26]) incremental.advanceTo(at(d));
    const full = new EloRunner(config, events);
    full.advanceTo(at(26));
    expect(incremental.snapshot()).toEqual(full.snapshot());
    expect(incremental.pairs).toEqual(full.pairs);
  });

  it('applies an event of k copies like k identical events in a row', () => {
    const copied = new EloRunner(config, [
      { ...ev('m1', 'A', 'B', 2, 1, at(1)), copies: 3 },
      ev('m2', 'B', 'C', 0, 0, at(2)),
    ]);
    const duplicated = new EloRunner(config, [
      ev('m1', 'A', 'B', 2, 1, at(1)),
      ev('m1', 'A', 'B', 2, 1, at(1)),
      ev('m1', 'A', 'B', 2, 1, at(1)),
      ev('m2', 'B', 'C', 0, 0, at(2)),
    ]);
    copied.advanceTo(at(3));
    duplicated.advanceTo(at(3));
    expect(copied.snapshot()).toEqual(duplicated.snapshot());
    expect(copied.pairs).toEqual(duplicated.pairs);
    // One event applied, three updates.
    expect(copied.appliedCount).toBe(2);
    expect(copied.pairs).toHaveLength(4);
  });

  it('refuses a non-integer or non-positive number of copies', () => {
    for (const copies of [0, 1.5]) {
      const r = new EloRunner(config, [
        { ...ev('m1', 'A', 'B', 1, 0, at(1)), copies },
      ]);
      expect(() => r.advanceTo(at(2))).toThrow(RangeError);
    }
  });

  it('refuses to go back in time', () => {
    const r = new EloRunner(config, []);
    r.advanceTo(at(5));
    expect(() => r.advanceTo(at(4))).toThrow(RangeError);
  });
});

describe('ordered logit calibration', () => {
  function synthetic(beta: number, c1: number, c2: number): CalibrationPair[] {
    // Expected-count design: for each rating difference, outcomes weighted by true probabilities
    // through replication at fine granularity (deterministic, no randomness).
    const out: CalibrationPair[] = [];
    for (let d = -300; d <= 300; d += 10) {
      const p = predictOrderedLogit({ beta, cut1: c1, cut2: c2 }, d);
      const n = 400;
      const counts = {
        AWAY: Math.round(p.awayWin * n),
        DRAW: Math.round(p.draw * n),
        HOME: Math.round(p.homeWin * n),
      };
      for (const [o, c] of Object.entries(counts)) {
        for (let i = 0; i < c; i += 1) {
          out.push({ ratingDiff: d, outcome: o as 'HOME' | 'DRAW' | 'AWAY' });
        }
      }
    }
    return out;
  }

  it('recovers known parameters (home advantage lives in the cut points)', () => {
    const fit = fitOrderedLogit(synthetic(0.006, -1.1, 0.2));
    expect(fit.ok).toBe(true);
    if (!fit.ok) return;
    expect(fit.value.beta).toBeCloseTo(0.006, 3);
    expect(fit.value.cut1).toBeCloseTo(-1.1, 1);
    expect(fit.value.cut2).toBeCloseTo(0.2, 1);
  });

  it('gives a valid 1X2 distribution and a draw at equal ratings', () => {
    const p = predictOrderedLogit({ beta: 0.005, cut1: -1, cut2: 0.3 }, 0);
    expect(p.homeWin + p.draw + p.awayWin).toBeCloseTo(1, 15);
    expect(p.draw).toBeGreaterThan(0.2);
    expect(p.homeWin).toBeGreaterThan(p.awayWin);
  });

  it('gradient matches finite differences', () => {
    const pairs = synthetic(0.004, -0.9, 0.4).slice(0, 2000);
    const m = { beta: 0.003, cut1: -0.7, cut2: 0.5 };
    const g = orderedLogitLikelihood(pairs, m).gradient;
    const h = 1e-6;
    const keys = ['beta', 'cut1', 'cut2'] as const;
    keys.forEach((k, i) => {
      const step = k === 'beta' ? 1e-8 : h;
      const up = orderedLogitLikelihood(pairs, {
        ...m,
        [k]: m[k] + step,
      }).value;
      const dn = orderedLogitLikelihood(pairs, {
        ...m,
        [k]: m[k] - step,
      }).value;
      expect(g[i]).toBeCloseTo((up - dn) / (2 * step), 3);
    });
  });

  it('refuses a calibration set without all three outcomes', () => {
    expect(
      fitOrderedLogit([
        { ratingDiff: 10, outcome: 'HOME' },
        { ratingDiff: -10, outcome: 'AWAY' },
      ]),
    ).toEqual({ ok: false, error: 'MISSING_OUTCOME_CLASS' });
  });
});
