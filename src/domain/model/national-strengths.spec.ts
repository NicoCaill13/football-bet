import { day, league } from '../../../test/support/synthetic-world';
import { buildLeagueTimeline } from './information-set';
import { Instant } from '../shared/instant';
import { NationalStrengths } from './national-strengths';

const clubs = (p: string) =>
  Array.from({ length: 6 }, (_, i) => `${p}${i + 1}`);
const A = clubs('a');
const B = clubs('b');
// Between the two seasons a6 leaves league A and b6 leaves league B; they swap divisions.
const A2 = [...A.slice(0, 5), 'b6'];
const B2 = [...B.slice(0, 5), 'a6'];
const leagues = [
  { code: 'A', records: [...league('A', 2023, A), ...league('A', 2024, A2)] },
  { code: 'B', records: [...league('B', 2023, B), ...league('B', 2024, B2)] },
].map((l) => ({
  code: l.code,
  timeline: buildLeagueTimeline(l.records, 'ESTIMATED_SIMULATION'),
}));
const strengths = (minimumEffectiveSampleSize = 3) =>
  new NationalStrengths(leagues, {
    xiPerDay: 0.0019,
    nu: 0.01,
    minimumEffectiveSampleSize,
  });

describe('NationalStrengths', () => {
  it('centres strengths on the division of the season, relegated clubs excluded', () => {
    const s = strengths();
    const values = A2.map((t) => {
      const r = s.at(t, '2024-2025', day(2024, 30));
      if (!r.ok) throw new Error(`${t} ${r.reason}`);
      return r.value;
    });
    const sum = (f: 'attack' | 'defence') =>
      values.reduce((t, v) => t + v[f], 0);
    expect(sum('attack')).toBeCloseTo(0, 12);
    expect(sum('defence')).toBeCloseTo(0, 12);
    expect(values[0].attack).toBeGreaterThan(values[4].attack);
  });

  it('follows successive divisions: the league is the one of the match date', () => {
    const s = strengths();
    const leagueOf = (season: string, year: number) => {
      const r = s.at('a6', season, day(year, 40));
      return r.ok ? r.value.leagueCode : r.reason;
    };
    expect(leagueOf('2023-2024', 2023)).toBe('A');
    expect(leagueOf('2024-2025', 2024)).toBe('B');
  });

  it('reads a calendar-year league next to an autumn-spring one', () => {
    // Second league: same clubs and scores as B, moved from August to March.
    const shift = 150 * 86_400_000;
    const calendarYear = leagues[1].timeline.results.map(({ record: r }) => ({
      ...r,
      schedule: {
        ...r.schedule,
        scheduledKickoffAt: (r.schedule.scheduledKickoffAt - shift) as Instant,
        availableAt: (r.schedule.availableAt - shift) as Instant,
      },
      result: r.result && {
        ...r.result,
        availableAt: (r.result.availableAt - shift) as Instant,
      },
    }));
    const s = new NationalStrengths(
      [
        leagues[0],
        {
          code: 'B',
          timeline: buildLeagueTimeline(calendarYear, 'ESTIMATED_SIMULATION'),
        },
      ],
      { xiPerDay: 0.0019, nu: 0.01, minimumEffectiveSampleSize: 3 },
    );
    // Autumn and spring decisions of the same continental season, both leagues known.
    for (const d of [60, 200]) {
      const league = (id: string) => {
        const r = s.at(id, '2024-2025', day(2024, d));
        return r.ok ? r.value.leagueCode : r.reason;
      };
      expect(league('a1')).toBe('A');
      expect(league('b1')).toBe('B');
    }
  });

  it('never invents a strength', () => {
    const s = strengths();
    const reason = (r: ReturnType<typeof s.at>) => (r.ok ? null : r.reason);
    expect(reason(s.at('unknown', '2024-2025', day(2024, 30)))).toBe(
      'LEAGUE_NOT_COVERED',
    );
    // Four rounds known: N_eff is just below 4 with time decay.
    expect(reason(strengths(4).at('a1', '2023-2024', day(2023, 16)))).toBe(
      'NEFF_BELOW_MIN',
    );
    expect(reason(s.at('a1', '2023-2024', day(2023, 16)))).toBeNull();
    expect(reason(s.at('a1', '2023-2024', day(2023, 0)))).toBe(
      'NATIONAL_FIT_FAILED',
    );
  });

  it('ignores results that are not available at the decision instant', () => {
    const at = day(2023, 25);
    const truncated = new NationalStrengths(
      leagues.map((l) => ({
        code: l.code,
        timeline: {
          ...l.timeline,
          results: l.timeline.results.filter((e) => e.at <= at),
        },
      })),
      { xiPerDay: 0.0019, nu: 0.01, minimumEffectiveSampleSize: 3 },
    );
    expect(strengths().at('a2', '2023-2024', at)).toEqual(
      truncated.at('a2', '2023-2024', at),
    );
  });
});
