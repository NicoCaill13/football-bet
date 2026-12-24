import { createHash } from 'node:crypto';
import { day, league, match } from '../../../test/support/synthetic-world';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { BacktestDataSource } from '../ports/backtest-store';
import { runContinental } from './continental-model';
import {
  ContinentalEvaluationConfig,
  evaluateContinental,
  TestSeasonLockedError,
  UCL_EVALUATION_CONFIG,
} from './evaluate-continental';
import { NationalStrengths } from '../../domain/model/national-strengths';
import { buildLeagueTimeline } from '../../domain/model/information-set';
import { FROZEN_UCL_VARIANT } from './ucl-settings';

const clubs = (p: string) =>
  Array.from({ length: 6 }, (_, i) => `${p}${i + 1}`);
const CODES = ['L1', 'LL', 'PPL'];
const domestic = new Map(
  CODES.map((c) => [
    c,
    [2023, 2024, 2025].flatMap((y) => league(c, y, clubs(c))),
  ]),
);
const cupSeason = (year: number): LeagueMatchRecord[] =>
  [22, 27, 32, 37, 42].flatMap((d, round) =>
    [
      ['L1', 'LL'],
      ['LL', 'PPL'],
      ['PPL', 'L1'],
    ].flatMap(([h, a], k) =>
      [0, 1].map((i) =>
        match(
          `cup-${year}-${round}-${k}-${i}`,
          year,
          `${h}${((round + i) % 6) + 1}`,
          `${a}${((round + 2 * i + 1) % 6) + 1}`,
          day(year, d),
          [(round + k + i) % 4, (round * k + i) % 3],
        ),
      ),
    ),
  );
const cup = [2023, 2024, 2025].flatMap(cupSeason);
const config: ContinentalEvaluationConfig = {
  ...UCL_EVALUATION_CONFIG,
  strengthLeagues: CODES,
  minimumEffectiveSampleSize: 3,
  horizonsMinutes: [10],
};
const hasher = {
  sha256: (s: string) => createHash('sha256').update(s).digest('hex'),
};

function source(cupRecords = cup) {
  const loaded: string[] = [];
  const s: BacktestDataSource = {
    loadLeague: (code, seasons) => {
      const all = code === 'UCL' ? cupRecords : domestic.get(code)!;
      const records = all.filter(
        (r) => !seasons || seasons.includes(r.seasonLabel),
      );
      if (code === 'UCL') loaded.push(...records.map((r) => r.seasonLabel));
      return Promise.resolve({
        competitionCode: code,
        records,
        versionEntries: records.map((r) => r.matchId).sort(),
        artifactIds: [],
        artifactSha256: [],
      });
    },
  };
  return { s, loaded };
}

const strengths = () =>
  new NationalStrengths(
    CODES.map((code) => ({
      code,
      timeline: buildLeagueTimeline(
        domestic.get(code)!,
        'ESTIMATED_SIMULATION',
      ),
    })),
    { xiPerDay: 0.0019, nu: 0.01, minimumEffectiveSampleSize: 3 },
  );
const VARIANT = {
  effects: 'SYMMETRIC',
  kappa: 0.1,
  halfLifeDays: 365,
} as const;
const run = (
  records: readonly LeagueMatchRecord[],
  targetSeason = '2024-2025',
  horizonMinutes = 10,
) =>
  runContinental({
    records,
    mode: 'ESTIMATED_SIMULATION',
    strengths: strengths(),
    leagueCodes: CODES,
    minimumLeagueLinks: 5,
    trainingHorizonMinutes: 10,
    horizonMinutes,
    targetSeasons: new Set([targetSeason]),
    variants: [VARIANT],
  });

describe('continental walk-forward', () => {
  it('skips with a reason, never with an invented strength', () => {
    const outsider = match(
      'out',
      2024,
      'L11',
      'nowhere',
      day(2024, 30),
      [1, 1],
    );
    const r = run([...cup, outsider]);
    expect(r.skips['2024-2025']).toEqual({ LEAGUE_NOT_COVERED: 1 });
    expect(r.rows.some((x) => x.matchId === 'out')).toBe(false);
    // First cup round ever: no past confrontation links the leagues.
    expect(run(cup, '2023-2024').skips['2023-2024']).toMatchObject({
      LEAGUE_GRAPH_DISCONNECTED: 6,
    });
  });

  it('refuses a decision at or after lockAt (kickoff - 5 min)', () => {
    expect(run(cup, '2024-2025', 6).rows).toHaveLength(30);
    expect(run(cup, '2024-2025', 5).skips['2024-2025']).toEqual({ LOCKED: 30 });
    expect(run(cup, '2024-2025', 0).skips['2024-2025']).toEqual({ LOCKED: 30 });
  });

  it('scores a match whose result was collected later without training on it', () => {
    const late = cup.map((r) =>
      r.matchId === 'cup-2024-0-0-0'
        ? match(
            r.matchId,
            2024,
            r.homeTeamId,
            r.awayTeamId,
            r.schedule.scheduledKickoffAt,
            [9, 0],
            { resultAt: day(2030, 0) },
          )
        : r,
    );
    const without = cup.filter((r) => r.matchId !== 'cup-2024-0-0-0');
    const a = run(late);
    const b = run(without);
    expect(a.rows).toHaveLength(b.rows.length + 1);
    expect(a.rows.find((r) => r.matchId === 'cup-2024-0-0-0')?.homeGoals).toBe(
      9,
    );
    expect(a.rows.filter((r) => r.matchId !== 'cup-2024-0-0-0')).toEqual(
      b.rows,
    );
  });
});

describe('evaluateContinental', () => {
  it('never loads the test season during selection', async () => {
    const { s, loaded } = source();
    const r = await evaluateContinental({
      source: s,
      hasher,
      engineVersion: 'test',
      phase: { kind: 'SELECTION' },
      config,
    });
    expect(new Set(loaded)).toEqual(new Set(['2023-2024', '2024-2025']));
    expect(r.season).toBe('2024-2025');
    expect(r.selection?.grid).toHaveLength(10);
    const lowest = Math.min(...r.selection!.grid.map((g) => g.criterion));
    expect(
      r.selection!.grid.find((g) => g.criterion === lowest)?.variant,
    ).toEqual(r.selection!.bestSymmetric);
    const { ALL, BIG_FIVE, CONTEXT } = r.horizons[0].groups;
    expect([ALL.count, BIG_FIVE.count, CONTEXT.count]).toEqual([30, 10, 20]);
    expect(ALL.models.ELO.count).toBe(30);
    expect(r.gate.group).toBe('ALL');
  });

  it('selects the same settings whatever the test-season results are', async () => {
    const altered = cup.map((r) =>
      r.seasonLabel === '2025-2026'
        ? { ...r, result: { ...r.result!, homeGoals: 8, awayGoals: 0 } }
        : r,
    );
    const evaluate = (records: LeagueMatchRecord[]) =>
      evaluateContinental({
        source: source(records).s,
        hasher,
        engineVersion: 'test',
        phase: { kind: 'SELECTION' },
        config,
      });
    expect(await evaluate(altered)).toEqual(await evaluate(cup));
  });

  it('refuses the test season without frozen settings, before reading data', async () => {
    const { s, loaded } = source();
    await expect(
      evaluateContinental({
        source: s,
        hasher,
        engineVersion: 'test',
        phase: { kind: 'TEST', frozen: null },
        config,
      }),
    ).rejects.toThrow(TestSeasonLockedError);
    expect(loaded).toEqual([]);
  });

  it('evaluates the test season with the frozen settings only', async () => {
    const r = await evaluateContinental({
      source: source().s,
      hasher,
      engineVersion: 'test',
      phase: { kind: 'TEST', frozen: VARIANT },
      config,
    });
    expect([r.season, r.selection, r.selected, r.gate.group]).toEqual([
      '2025-2026',
      null,
      VARIANT,
      'BIG_FIVE',
    ]);
  });

  it('keeps the frozen settings inside the validated grid', () => {
    if (FROZEN_UCL_VARIANT === null) return;
    const v: { kappa: number | null; halfLifeDays: number } =
      FROZEN_UCL_VARIANT;
    expect(UCL_EVALUATION_CONFIG.grid.kappa).toContain(v.kappa);
    expect(UCL_EVALUATION_CONFIG.grid.halfLifeDays).toContain(v.halfLifeDays);
  });
});
