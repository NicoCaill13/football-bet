import { buildLeagueTimeline } from '../../domain/model/information-set';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { instantFromEpochMs } from '../../domain/shared/instant';
import { runDualTemporal, variantKey } from './dual-temporal-model';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { runGoalModels } from './goal-models';

const DAY = 86_400_000;

/** 6 teams, three double round robins in one season, deterministic scores. */
function league(): LeagueMatchRecord[] {
  const teams = ['a', 'b', 'c', 'd', 'e', 'f'];
  const out: LeagueMatchRecord[] = [];
  let n = 0;
  for (let rep = 0; rep < 3; rep++)
    for (const h of teams)
      for (const a of teams) {
        if (h === a) continue;
        const kickoff = Date.UTC(2020, 7, 1, 15) + n * 2 * DAY;
        out.push({
          matchId: `m${String(n).padStart(3, '0')}`,
          seasonLabel: '2020-2021',
          homeTeamId: h,
          awayTeamId: a,
          schedule: {
            versionId: `s${n}`,
            scheduledKickoffAt: instantFromEpochMs(kickoff),
            kickoffPrecision: 'EXACT_TIME',
            isNeutralVenue: false,
            status: 'SCHEDULED',
            isConfirmed: true,
            collectedAt: instantFromEpochMs(Date.UTC(2026, 0, 1)),
            availableAt: instantFromEpochMs(kickoff - 7 * DAY),
            availabilityQuality: 'ESTIMATED',
          },
          result: {
            homeGoals: (n * 7) % 4,
            awayGoals: (n * 5 + 1) % 3,
            collectedAt: instantFromEpochMs(Date.UTC(2026, 0, 1)),
            availableAt: instantFromEpochMs(kickoff + 150 * 60_000),
            availabilityQuality: 'ESTIMATED',
          },
          eligibleForGoalModel: true,
          eligibleForRating: true,
          eligibleForEvaluation: true,
        });
        n++;
      }
  return out;
}

const champion: GoalModelConfig = {
  halfLifeDays: 365,
  nu: 0.01,
  promotedTeamPrior: false,
  xiPerDay: 0.0019,
};

describe('runDualTemporal', () => {
  const records = league();
  const timeline = buildLeagueTimeline(records, 'ESTIMATED_SIMULATION');
  const seasons = new Set(['2020-2021']);
  const variants = [
    { shortHalfLifeDays: 45, eta: 0 },
    { shortHalfLifeDays: 45, eta: 0.3 },
    { shortHalfLifeDays: 90, eta: 0.3 },
  ];
  const dual = runDualTemporal({
    timeline,
    records,
    long: champion,
    variants,
    horizonsMinutes: [10],
    seasons,
  });
  const rows = dual.rows.get(10)!;

  it('eta = 0 reproduces the champion Poisson exactly, with the same N_eff gate', () => {
    const goal = runGoalModels({
      timeline,
      records,
      config: champion,
      horizonsMinutes: [10],
      seasons,
    }).rows.get(10)!;
    const byId = new Map(goal.map((r) => [r.matchId, r]));
    expect(rows.length).toBeGreaterThan(50);
    for (const row of rows) {
      const g = byId.get(row.matchId)!;
      expect(row.variants.get(variantKey(variants[0]))).toEqual(g.poisson);
      expect(row.minEffectiveMatches).toBe(g.minEffectiveMatches);
      expect(row.minEffectiveMatchesShort).toBeLessThanOrEqual(
        row.minEffectiveMatches,
      );
    }
  });

  it('eta > 0 moves the prediction and the short half-life matters', () => {
    const last = rows[rows.length - 1];
    const p0 = last.variants.get('45|0')!;
    const p45 = last.variants.get('45|0.3')!;
    const p90 = last.variants.get('90|0.3')!;
    expect(p45.homeWin).not.toBe(p0.homeWin);
    expect(p90.homeWin).not.toBe(p45.homeWin);
    expect(p45.homeWin + p45.draw + p45.awayWin).toBeCloseTo(1, 12);
  });

  it('fits each information set once per scale and is deterministic', () => {
    const again = runDualTemporal({
      timeline,
      records,
      long: champion,
      variants,
      horizonsMinutes: [10],
      seasons,
    });
    expect(again.diagnostics.informationSets).toBe(
      dual.diagnostics.informationSets,
    );
    expect([
      ...again.rows.get(10)!.map((r) => [...r.variants.values()]),
    ]).toEqual(rows.map((r) => [...r.variants.values()]));
  });

  it('refuses a long scale with a promoted-team prior', () => {
    expect(() =>
      runDualTemporal({
        timeline,
        records,
        long: { ...champion, promotedTeamPrior: true },
        variants,
        horizonsMinutes: [10],
        seasons,
      }),
    ).toThrow();
  });
});
