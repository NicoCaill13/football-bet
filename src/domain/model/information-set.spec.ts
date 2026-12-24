import { addMinutes, Instant, instantFromEpochMs } from '../shared/instant';
import {
  buildLeagueTimeline,
  decisionFor,
  informationAt,
  LeagueMatchRecord,
  upcomingDecision,
} from './information-set';

const day = (d: number, h: number, m = 0): Instant =>
  instantFromEpochMs(Date.UTC(2025, 2, d, h, m));

const COLLECTED = day(28, 12); // every record collected long after the season (import)

function record(
  id: string,
  home: string,
  away: string,
  kickoff: Instant,
  goals: [number, number] | null,
  overrides: Partial<LeagueMatchRecord> = {},
): LeagueMatchRecord {
  return {
    matchId: id,
    seasonLabel: '2024-2025',
    homeTeamId: home,
    awayTeamId: away,
    schedule: {
      versionId: `s-${id}`,
      scheduledKickoffAt: kickoff,
      kickoffPrecision: 'EXACT_TIME',
      isNeutralVenue: false,
      status: 'SCHEDULED',
      isConfirmed: true,
      collectedAt: COLLECTED,
      availableAt: addMinutes(kickoff, -7 * 24 * 60),
      availabilityQuality: 'ESTIMATED',
    },
    result: goals
      ? {
          homeGoals: goals[0],
          awayGoals: goals[1],
          collectedAt: COLLECTED,
          availableAt: addMinutes(kickoff, 150),
          availabilityQuality: 'ESTIMATED',
        }
      : null,
    eligibleForGoalModel: true,
    eligibleForRating: true,
    eligibleForEvaluation: true,
    ...overrides,
  };
}

const history = [
  record('h1', 'A', 'B', day(1, 15), [1, 0]),
  record('h2', 'C', 'D', day(1, 17), [2, 2]),
  record('h3', 'E', 'F', day(2, 15), [0, 1]),
];
const early = record('m1500', 'A', 'C', day(8, 15), [3, 0]);
const late = record('m1600', 'B', 'D', day(8, 16), [1, 1]);
const evening = record('m1800', 'E', 'F', day(8, 18), [2, 1]);
const all = [...history, early, late, evening];
const config = { xiPerDay: 0.0019, nu: 0.01 };

function trainingIds(target: LeagueMatchRecord, horizon: number): string[] {
  const timeline = buildLeagueTimeline(all, 'ESTIMATED_SIMULATION');
  const d = decisionFor(target, horizon, 'ESTIMATED_SIMULATION');
  if (!d.ok) throw new Error(d.reason);
  const { teamIds, problem } = informationAt(
    timeline,
    target,
    d.decisionAt,
    config,
  ).build();
  return problem.matches
    .map((m) => `${teamIds[m.home]}-${teamIds[m.away]}`)
    .sort();
}

describe('information set at decision instant (no leakage)', () => {
  it('15:00 result is not available for the 16:00 match at H-10min (15:50)', () => {
    expect(trainingIds(late, 10)).toEqual(['A-B', 'C-D', 'E-F']);
  });

  it('15:00 result (estimated 17:30) is available for the 18:00 match at H-10min', () => {
    expect(trainingIds(evening, 10)).toContain('A-C');
  });

  it('never admits the target result itself', () => {
    const timeline = buildLeagueTimeline(all, 'ESTIMATED_SIMULATION');
    const d = decisionFor(evening, 10, 'ESTIMATED_SIMULATION');
    if (!d.ok) throw new Error(d.reason);
    const n = informationAt(timeline, evening, d.decisionAt, config).build()
      .problem.matches.length;
    expect(n).toBe(4); // three history matches + the 15:00 match, not the 18:00 target
  });

  it('excludes results not eligible for the goal model', () => {
    const award = record('aw', 'A', 'D', day(5, 15), [3, 0], {
      eligibleForGoalModel: false,
    });
    const timeline = buildLeagueTimeline(
      [...all, award],
      'ESTIMATED_SIMULATION',
    );
    const d = decisionFor(late, 10, 'ESTIMATED_SIMULATION');
    if (!d.ok) throw new Error(d.reason);
    expect(
      informationAt(timeline, late, d.decisionAt, config).build().problem
        .matches,
    ).toHaveLength(3);
  });

  it('weights decay with age and the latest admitted match has weight 1', () => {
    const timeline = buildLeagueTimeline(all, 'ESTIMATED_SIMULATION');
    const d = decisionFor(late, 10, 'ESTIMATED_SIMULATION');
    if (!d.ok) throw new Error(d.reason);
    const w = informationAt(timeline, late, d.decisionAt, config)
      .build()
      .problem.matches.map((m) => m.weight);
    expect(Math.max(...w)).toBe(1);
    expect(Math.min(...w)).toBeCloseTo(Math.exp(-0.0019 * 1), 12);
  });

  it('shares the fit key within an identical information set only', () => {
    const timeline = buildLeagueTimeline(all, 'ESTIMATED_SIMULATION');
    const key = (t: LeagueMatchRecord, h: number) => {
      const d = decisionFor(t, h, 'ESTIMATED_SIMULATION');
      if (!d.ok) throw new Error(d.reason);
      return informationAt(timeline, t, d.decisionAt, config).key;
    };
    expect(key(early, 10)).toBe(key(late, 10)); // nothing new between 14:50 and 15:50
    expect(key(late, 10)).not.toBe(key(evening, 10)); // the 15:00 result arrived at 17:30
  });
});

describe('decisionFor: pre-match lock and perimeters', () => {
  it('admits H-24h, H-60min and H-10min, all strictly before lockAt', () => {
    for (const h of [1440, 60, 10]) {
      const d = decisionFor(late, h, 'ESTIMATED_SIMULATION');
      expect(d.ok).toBe(true);
      if (d.ok) expect(d.decisionAt).toBeLessThan(d.lockAt);
    }
  });

  it('rejects a decision at or after lockAt', () => {
    expect(decisionFor(late, 5, 'ESTIMATED_SIMULATION')).toEqual({
      ok: false,
      reason: 'LOCKED',
    });
    expect(decisionFor(late, 0, 'ESTIMATED_SIMULATION')).toEqual({
      ok: false,
      reason: 'LOCKED',
    });
  });

  it('rejects date-only kickoffs and matches without result or evaluation eligibility', () => {
    const dateOnly = record('d', 'A', 'B', day(9, 0), [1, 0]);
    expect(
      decisionFor(
        {
          ...dateOnly,
          schedule: { ...dateOnly.schedule, kickoffPrecision: 'DATE_ONLY' },
        },
        10,
        'ESTIMATED_SIMULATION',
      ),
    ).toEqual({ ok: false, reason: 'DATE_ONLY_KICKOFF' });
    expect(
      decisionFor({ ...late, result: null }, 10, 'ESTIMATED_SIMULATION'),
    ).toEqual({
      ok: false,
      reason: 'NO_RESULT',
    });
    expect(
      decisionFor(
        { ...late, eligibleForEvaluation: false },
        10,
        'ESTIMATED_SIMULATION',
      ),
    ).toEqual({ ok: false, reason: 'NOT_ELIGIBLE_FOR_EVALUATION' });
  });

  it('keeps the strict (prospective) perimeter empty when nothing is OBSERVED', () => {
    expect(decisionFor(late, 10, 'PROSPECTIVE')).toEqual({
      ok: false,
      reason: 'SCHEDULE_NOT_AVAILABLE',
    });
    const strict = buildLeagueTimeline(all, 'PROSPECTIVE');
    expect(strict.results).toHaveLength(0);
    expect(strict.schedules).toHaveLength(0);
  });

  it('admits OBSERVED data in the strict perimeter only once collected', () => {
    const observed = (r: LeagueMatchRecord): LeagueMatchRecord => ({
      ...r,
      schedule: {
        ...r.schedule,
        availabilityQuality: 'OBSERVED',
        collectedAt: r.schedule.availableAt,
      },
      result: r.result && {
        ...r.result,
        availabilityQuality: 'OBSERVED',
        collectedAt: addMinutes(r.result.availableAt, 30),
      },
    });
    const obs = all.map(observed);
    const timeline = buildLeagueTimeline(obs, 'PROSPECTIVE');
    const target = obs.find((r) => r.matchId === 'm1800') as LeagueMatchRecord;
    const d = decisionFor(target, 10, 'PROSPECTIVE');
    if (!d.ok) throw new Error(d.reason);
    // 15:00 result available 17:30 but only collected 18:00: not admitted at 17:50.
    const n = informationAt(timeline, target, d.decisionAt, config).build()
      .problem.matches.length;
    expect(n).toBe(3);
  });
});

describe('PRODUCTION timeline', () => {
  it('admits an estimated result only once this system has collected it', () => {
    const imported = day(5, 12);
    const r = record('p1', 'A', 'B', day(1, 15), [1, 0], {
      result: {
        homeGoals: 1,
        awayGoals: 0,
        collectedAt: imported,
        availableAt: addMinutes(day(1, 15), 150),
        availabilityQuality: 'ESTIMATED',
      },
    });
    const production = buildLeagueTimeline([r], 'PRODUCTION');
    const simulation = buildLeagueTimeline([r], 'ESTIMATED_SIMULATION');
    expect(production.results[0].at).toBe(imported);
    expect(simulation.results[0].at).toBe(addMinutes(day(1, 15), 150));
  });
});

describe('upcomingDecision', () => {
  const T = day(8, 12);
  const end = day(16, 12);
  const upcoming = (
    kickoff: Instant,
    overrides: Partial<LeagueMatchRecord['schedule']> = {},
  ) => {
    const r = record('u', 'A', 'B', kickoff, null);
    return {
      ...r,
      schedule: { ...r.schedule, collectedAt: day(1, 0), ...overrides },
    };
  };

  it('accepts a confirmed fixture inside the window, with lockAt = kickoff - 5 min', () => {
    expect(
      upcomingDecision(upcoming(day(9, 20)), T, end, 'PRODUCTION'),
    ).toEqual({
      ok: true,
      lockAt: day(9, 19, 55),
    });
  });

  it('rejects at and after lockAt, and before kickoff the window is (T, end]', () => {
    expect(
      upcomingDecision(upcoming(day(8, 12, 5)), T, end, 'PRODUCTION'),
    ).toEqual({
      ok: false,
      reason: 'LOCKED',
    });
    expect(
      upcomingDecision(upcoming(day(8, 12, 4)), T, end, 'PRODUCTION'),
    ).toEqual({
      ok: false,
      reason: 'LOCKED',
    });
    expect(upcomingDecision(upcoming(T), T, end, 'PRODUCTION').ok).toBe(false);
    expect(
      upcomingDecision(upcoming(day(16, 12, 1)), T, end, 'PRODUCTION'),
    ).toEqual({
      ok: false,
      reason: 'OUTSIDE_WINDOW',
    });
  });

  it('never publishes a provisional slot (SCHEDULED without confirmed time)', () => {
    expect(
      upcomingDecision(
        upcoming(day(9, 20), { isConfirmed: false }),
        T,
        end,
        'PRODUCTION',
      ),
    ).toEqual({ ok: false, reason: 'NOT_CONFIRMED' });
  });

  it('refuses a schedule this system collected after T', () => {
    expect(
      upcomingDecision(
        upcoming(day(9, 20), { collectedAt: day(8, 13) }),
        T,
        end,
        'PRODUCTION',
      ),
    ).toEqual({ ok: false, reason: 'SCHEDULE_NOT_AVAILABLE' });
  });
});
