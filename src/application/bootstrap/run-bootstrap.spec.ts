import { DEFAULT_BOOTSTRAP_CRITERION } from '../../domain/bootstrap/temporal-bootstrap';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { instantFromEpochMs } from '../../domain/shared/instant';
import { LeagueDataset } from '../ports/backtest-store';
import {
  FrozenChoices,
  prepareBootstrap,
  prudentProbabilities,
  runBootstrapDraw,
  summarizeBootstrap,
} from './run-bootstrap';

const DAY = 86_400_000;

/** 6 teams, two seasons of double round robins (training, then test), coherent scores. */
function dataset(code: string, offset: number): LeagueDataset {
  const teams = ['a', 'b', 'c', 'd', 'e', 'f'].map((t) => `${code}-${t}`);
  const records: LeagueMatchRecord[] = [];
  let n = 0;
  for (const season of ['2020-2021', '2021-2022'])
    for (let rep = 0; rep < 2; rep++)
      for (const h of teams)
        for (const a of teams) {
          if (h === a) continue;
          const kickoff = Date.UTC(2020, 7, 1, 15) + n * 3 * DAY + offset;
          records.push({
            matchId: `${code}${String(n).padStart(4, '0')}`,
            seasonLabel: season,
            homeTeamId: h,
            awayTeamId: a,
            schedule: {
              versionId: `${code}s${n}`,
              scheduledKickoffAt: instantFromEpochMs(kickoff),
              kickoffPrecision: 'EXACT_TIME',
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
  return {
    competitionCode: code,
    records,
    versionEntries: [],
    artifactIds: [],
    artifactSha256: [],
  };
}

const frozen: FrozenChoices = {
  goalModel: { halfLifeDays: 365, nu: 0.01, promotedTeamPrior: false },
  elo: { initialRating: 1500, k: 20, homeAdvantage: 40, seasonRegression: 0.2 },
  minimumEffectiveSampleSize: 4,
  horizonMinutes: 10,
  testSeasons: ['2021-2022'],
  independent: {
    MATCH_RESULT: {
      sources: ['POISSON', 'DIXON_COLES', 'ELO'],
      weights: [0.2, 0.5, 0.3],
      calibration: [0.9, 0.05, 0.02],
    },
    OVER_UNDER_2_5: {
      sources: ['POISSON', 'DIXON_COLES'],
      weights: [0.5, 0.5],
      calibration: [0.8, -0.05],
    },
    BTTS: {
      sources: ['POISSON', 'DIXON_COLES'],
      weights: [0, 1],
      calibration: [0.7, -0.08],
    },
  },
};

describe('temporal bootstrap run', () => {
  const datasets = [dataset('L1', 0), dataset('PL', 3600_000)];
  const ctx = prepareBootstrap(datasets, frozen);

  it('prepares joint UTC weeks and a non-empty base perimeter per competition', () => {
    expect(ctx.weeks.length).toBeGreaterThan(50);
    expect(ctx.basePerimeter.L1).toBeGreaterThan(20);
    expect(ctx.basePerimeter.PL).toBeGreaterThan(20);
  });

  it('a draw is reproducible and does not depend on the worker split', () => {
    const sequential = [0, 1, 2, 3, 4].map((i) => runBootstrapDraw(ctx, 42, i));
    // Two "workers" taking interleaved indices, each with its own prepared context.
    const workerCtx = prepareBootstrap(datasets, frozen, ctx.basePerimeter);
    const split: ReturnType<typeof runBootstrapDraw>[] = [];
    for (const i of [1, 3]) split[i] = runBootstrapDraw(workerCtx, 42, i);
    for (const i of [0, 2, 4]) split[i] = runBootstrapDraw(ctx, 42, i);
    expect(split).toEqual(sequential);
    expect(sequential[0].gains).not.toEqual(sequential[1].gains);
  });

  it('summarizes per competition and market with the 300 / 0.1 / 285 criterion', () => {
    const draws = [0, 1, 2].map((i) => runBootstrapDraw(ctx, 42, i));
    const report = summarizeBootstrap(ctx, draws, DEFAULT_BOOTSTRAP_CRITERION);
    expect(report.results.L1.MATCH_RESULT.draws).toBe(3);
    // Fewer than 285 successes by construction: never a PASS.
    expect(report.results.L1.MATCH_RESULT.verdict).toBe('INCONCLUSIVE');
    expect(Object.keys(report.results.PL)).toEqual([
      'MATCH_RESULT',
      'OVER_UNDER_2_5',
      'BTTS',
    ]);
  });

  it('prudent probabilities: lower quantile over draws, null below the success floor', () => {
    const draws = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) =>
      runBootstrapDraw(ctx, 42, i),
    );
    const loose = {
      ...DEFAULT_BOOTSTRAP_CRITERION,
      draws: 10,
      minimumSuccesses: 9,
    };
    const prudent = prudentProbabilities(ctx, draws, loose);
    expect(prudent.size).toBe(ctx.basePerimeter.L1 + ctx.basePerimeter.PL);
    const [matchId, first] = [...prudent.entries()][0];
    expect(first.probabilities).toHaveLength(5);
    const homeDraws = draws
      .map((d) => d.probabilities.get(matchId)![0])
      .sort((a, b) => a - b);
    expect(first.prudent[0]).toBe(homeDraws[0]); // ceil(0.1 * 10) = 1st smallest
    const strict = prudentProbabilities(
      ctx,
      draws,
      DEFAULT_BOOTSTRAP_CRITERION,
    );
    expect([...strict.values()][0].prudent).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});
