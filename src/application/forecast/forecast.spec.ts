import { league } from '../../../test/support/synthetic-world';
import {
  buildLeagueTimeline,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { evaluateSeasons } from './evaluated-rows';
import { createPoissonForecaster } from './poisson-forecaster';

const MODE = 'ESTIMATED_SIMULATION' as const;
const SETTINGS = { xiPerDay: 0.0019, nu: 0.01 };

describe('shared forecast loop', () => {
  const records: LeagueMatchRecord[] = league('L1', 2024, ['a', 'b', 'c', 'd']);
  const seasons = new Set([records[0].seasonLabel]);
  const timeline = buildLeagueTimeline(records, MODE);
  const last = [...records].sort(
    (a, b) => b.schedule.scheduledKickoffAt - a.schedule.scheduledKickoffAt,
  )[0];

  it('evaluates the requested seasons in match id order and counts every skip', () => {
    const skipped: string[] = [];
    const rows = evaluateSeasons({
      records: [...records].reverse(),
      seasons,
      horizonsMinutes: [10, 60],
      mode: MODE,
      onSkip: (reason) => skipped.push(reason),
      forecast: (target) =>
        target.matchId === last.matchId ? 'NO_MODEL' : { value: 1 },
    });
    expect([...rows.keys()]).toEqual([10, 60]);
    const ids = rows.get(10)!.map((r) => r.matchId);
    expect(ids).toEqual([...ids].sort());
    expect(ids).toHaveLength(records.length - 1);
    expect(skipped).toEqual(['NO_MODEL', 'NO_MODEL']);
    for (const r of rows.get(10)!) expect(r.decisionAt).toBeLessThan(r.lockAt);
  });

  it('shares one fit between decisions that see the same data', () => {
    const forecaster = createPoissonForecaster(timeline, SETTINGS);
    const at = last.schedule.scheduledKickoffAt;
    const first = forecaster.forecast(last, at);
    expect(forecaster.forecast(last, at)).toEqual(first);
    expect(forecaster.fits()).toHaveLength(1);
    if (!first.ok) throw new Error(first.error.error);
    const { homeWin, draw, awayWin } = first.value.markets;
    expect(homeWin + draw + awayWin).toBeCloseTo(1, 10);
  });

  it('reports the failing stage when no result is known yet', () => {
    const forecaster = createPoissonForecaster(timeline, SETTINGS);
    const first = [...records].sort(
      (a, b) => a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt,
    )[0];
    const r = forecaster.forecast(first, first.schedule.scheduledKickoffAt);
    expect(r).toMatchObject({ ok: false, error: { stage: 'FIT' } });
    expect(forecaster.fits()).toHaveLength(1);
  });
});
