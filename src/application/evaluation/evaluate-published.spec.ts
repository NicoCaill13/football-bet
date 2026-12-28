import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import {
  EvaluationSnapshot,
  OfficialPrediction,
  ResultVersion,
} from '../ports/evaluation-reader';
import { evaluatePublished } from './evaluate-published';

const NOW = Date.UTC(2027, 5, 1) as Instant;
const day = (n: number) => (NOW + n * MS_PER_DAY) as Instant;

const prediction = (
  matchId: string,
  kickoff: number,
  changes: Partial<OfficialPrediction> = {},
): OfficialPrediction => ({
  matchId,
  competitionCode: 'PL',
  seasonLabel: '2026-2027',
  homeTeam: 'H',
  awayTeam: 'A',
  model: 'POISSON',
  modelVersion: 'v1',
  decisionAt: day(kickoff - 1),
  predictedKickoffAt: day(kickoff),
  latestSchedule: { status: 'SCHEDULED', scheduledKickoffAt: day(kickoff) },
  probabilities: {
    homeWin: 0.5,
    draw: 0.3,
    awayWin: 0.2,
    over25: 0.6,
    under25: 0.4,
    bttsYes: 0.55,
    bttsNo: 0.45,
  },
  ...changes,
});

const result = (
  matchId: string,
  kickoff: number,
  changes: Partial<ResultVersion> = {},
): ResultVersion => ({
  matchId,
  competitionCode: 'PL',
  version: 1,
  kind: 'REGULATION_FINAL',
  homeGoals: 2,
  awayGoals: 1,
  availableAt: day(kickoff + 0.5),
  availabilityEstimated: false,
  latestKickoffAt: day(kickoff),
  eligibleForEvaluation: true,
  ...changes,
});

/** 50 home wins 2-1, 30 draws 0-0, 20 away wins 0-1, long before any prediction. */
const history = (count = 100): ResultVersion[] =>
  Array.from({ length: count }, (_, i) =>
    result(`old-${i}`, -400, {
      homeGoals: i % 10 < 5 ? 2 : 0,
      awayGoals: i % 10 < 5 || i % 10 >= 8 ? 1 : 0,
    }),
  );

const evaluate = (
  snapshot: Partial<EvaluationSnapshot>,
  window: { from?: Instant; to?: Instant } = {},
) =>
  evaluatePublished({
    reader: {
      read: async () => ({
        now: NOW,
        predictions: [],
        results: [],
        ...snapshot,
      }),
    },
    competitions: ['PL', 'LL'],
    from: window.from ?? null,
    to: window.to ?? null,
  });

describe('evaluatePublished', () => {
  it('never pools two models: one block each, every match counted once', async () => {
    const elo = {
      model: 'ELO',
      probabilities: { homeWin: 0.4, draw: 0.3, awayWin: 0.3 },
    } as const;
    const { models } = await evaluate({
      predictions: [
        prediction('a', -10),
        prediction('a', -10, elo),
        prediction('b', -9),
      ],
      results: [result('a', -10), result('b', -9)],
    });
    expect(models.map((m) => [m.model, m.published, m.evaluated])).toEqual([
      ['ELO', 1, 1],
      ['POISSON', 2, 2],
    ]);
    const [eloModel, poisson] = models;
    expect(eloModel.global.MATCH_RESULT!.count).toBe(1);
    expect(eloModel.global.MATCH_RESULT!.logLoss).toBeCloseTo(-Math.log(0.4));
    expect(eloModel.global.BTTS).toBeNull();
    expect(poisson.global.MATCH_RESULT!.count).toBe(2);
    expect(poisson.global.MATCH_RESULT!.logLoss).toBeCloseTo(Math.LN2);
  });

  describe('consensus against Poisson', () => {
    const consensus = (
      matchId: string,
      kickoff: number,
      homeWin: number,
      changes: Partial<OfficialPrediction> = {},
    ): OfficialPrediction => {
      const p = prediction(matchId, kickoff, changes);
      const rest = (1 - homeWin) / 2;
      return {
        ...p,
        model: 'CONSENSUS_INDEPENDENT',
        probabilities: {
          ...p.probabilities,
          homeWin,
          draw: rest,
          awayWin: rest,
        },
      };
    };

    it('compares common evaluated matches only, and counts the others', async () => {
      const { comparison } = await evaluate({
        predictions: [
          prediction('both', -10),
          consensus('both', -10, 0.6),
          prediction('late', -9),
          consensus('late', -9, 0.6, { decisionAt: day(-9.5) }),
          prediction('poisson', -8),
          consensus('consensus', -7, 0.6),
          // Published for both, but evaluable for Poisson only.
          prediction('moved', -6),
          consensus('moved', -6, 0.6, { predictedKickoffAt: day(-20) }),
        ],
        results: ['both', 'late', 'poisson', 'consensus', 'moved'].map(
          (id, i) => result(id, -10 + i),
        ),
      });
      expect(comparison).toMatchObject({
        common: 2,
        referenceOnly: 2,
        challengerOnly: 1,
        differentDecisionTime: 1,
      });
      const { gap, verdict } = comparison!.markets.MATCH_RESULT;
      expect(gap.count).toBe(2);
      // Home wins, announced at 0.6 against 0.5.
      expect(gap.meanDifference).toBeCloseTo(Math.log(0.5 / 0.6), 12);
      expect(verdict).toBe('SAMPLE_TOO_SMALL');
      expect(comparison!.markets.BTTS.gap.meanDifference).toBe(0);
    });

    it('says nothing while one of the models has no match', async () => {
      const { comparison } = await evaluate({
        predictions: [prediction('a', -10)],
        results: [result('a', -10)],
      });
      expect(comparison).toBeNull();
    });
  });

  it('splits by model version, competition and season', async () => {
    const { models } = await evaluate({
      predictions: [
        prediction('a', -10),
        prediction('b', -9, { modelVersion: 'v2', competitionCode: 'LL' }),
      ],
      results: [result('a', -10), result('b', -9, { competitionCode: 'LL' })],
    });
    expect(Object.keys(models[0].byModelVersion)).toEqual(['v1', 'v2']);
    expect(Object.keys(models[0].byCompetition)).toEqual(['LL', 'PL']);
    expect(models[0].bySeason['2026-2027'].BTTS!.count).toBe(2);
  });

  it('counts every published match once, evaluated or excluded, without probabilities', async () => {
    const { models } = await evaluate({
      predictions: [
        prediction('ok', -10),
        prediction('moved', -9, { predictedKickoffAt: day(-20) }),
        prediction('next', 2),
        prediction('late', -1),
      ],
      results: [result('ok', -10), result('moved', -9)],
    });
    const [m] = models;
    expect(m.excluded).toEqual({
      SCHEDULE_CHANGED: 1,
      NOT_KICKED_OFF: 1,
      AWAITING_RESULT: 1,
    });
    expect(m.evaluated + m.excludedMatches.length).toBe(m.published);
    expect(JSON.stringify(m.excludedMatches)).not.toMatch(/homeWin|probab/);
  });

  it('measures the coverage from the first published match', async () => {
    const { models } = await evaluate({
      predictions: [
        prediction('a', -10),
        prediction('moved', -9, { predictedKickoffAt: day(-20) }),
      ],
      results: [
        ...history(),
        result('a', -10),
        result('moved', -9),
        result('missed', -8),
        result('award', -8, { kind: 'ADMINISTRATIVE_AWARD' }),
      ],
    });
    expect(models[0].coverage).toEqual({
      from: day(-10),
      finished: 3,
      evaluated: 1,
      excluded: 1,
      notPublished: 1,
    });
  });

  it('keeps kickoffs in [from, to)', async () => {
    const { models } = await evaluate(
      {
        predictions: [-12, -10, -8].map((d) => prediction(`m${d}`, d)),
        results: [-12, -10, -8].map((d) => result(`m${d}`, d)),
      },
      { from: day(-12), to: day(-8) },
    );
    expect(models[0].published).toBe(2);
    expect(models[0].coverage.finished).toBe(2);
  });

  it('uses the same known results as baseline on the three markets', async () => {
    const { models } = await evaluate({
      predictions: [prediction('a', -10)],
      results: [...history(), result('a', -10)],
    });
    const { MATCH_RESULT, OVER_UNDER_2_5, BTTS } = models[0].global;
    for (const market of [MATCH_RESULT, OVER_UNDER_2_5, BTTS])
      expect(market!.baselineLogLoss).toBeCloseTo(-Math.log(0.5));
    expect(BTTS!.gain.meanDifference).toBeCloseTo(
      -Math.log(0.55) + Math.log(0.5),
    );
  });

  it('ignores a result known exactly at the decision, and other competitions', async () => {
    const baselineOf = async (extra: ResultVersion) => {
      const { models } = await evaluate({
        predictions: [prediction('a', -10)],
        results: [...history(99), extra, result('a', -10)],
      });
      return models[0].global.BTTS!.baselineLogLoss;
    };
    const at = (availableAt: number) =>
      result('last', -400, { availableAt: availableAt as Instant });
    expect(await baselineOf(at(day(-11)))).toBeNull();
    expect(await baselineOf(at(day(-11) - 1))).not.toBeNull();
    expect(
      await baselineOf(result('last', -400, { competitionCode: 'LL' })),
    ).toBeNull();
  });

  it('scores the corrected result, but keeps the score known at the decision in the baseline', async () => {
    const corrected = (matchId: string, kickoff: number) => [
      result(matchId, kickoff),
      result(matchId, kickoff, {
        version: 2,
        homeGoals: 0,
        awayGoals: 1,
        availableAt: day(-1),
      }),
    ];
    const { models } = await evaluate({
      predictions: [prediction('a', -10)],
      results: [
        ...history().slice(1),
        ...corrected('old-0', -400),
        ...corrected('a', -10),
      ],
    });
    expect(models[0].correctedResults).toBe(1);
    const { MATCH_RESULT } = models[0].global;
    expect(MATCH_RESULT!.logLoss).toBeCloseTo(-Math.log(0.2));
    expect(MATCH_RESULT!.baselineLogLoss).toBeCloseTo(-Math.log(0.2));
  });

  it('flags a drift in a dedicated field, for a model far too sure of itself', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => i);
    const kickoff = (i: number) => -100 + (i % 10) * 7;
    const { driftDetected, models } = await evaluate({
      predictions: ids.map((i) =>
        prediction(`m${i}`, kickoff(i), {
          probabilities: { homeWin: 0.98, draw: 0.01, awayWin: 0.01 },
        }),
      ),
      results: ids.map((i) =>
        result(`m${i}`, kickoff(i), { homeGoals: i % 3, awayGoals: 1 }),
      ),
    });
    expect(models[0].global.MATCH_RESULT!.drift).toBe('DRIFT_DETECTED');
    expect([driftDetected, models[0].driftDetected]).toEqual([true, true]);
  });

  it('gives an empty report without any published match', async () => {
    const report = await evaluate({ results: history() });
    expect(report.models).toEqual([]);
    expect(report.driftDetected).toBe(false);
  });

  it('never writes NaN or Infinity', async () => {
    const report = await evaluate({ predictions: [prediction('next', 2)] });
    const check = (value: unknown): void => {
      if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
      else if (value && typeof value === 'object')
        Object.values(value).forEach(check);
    };
    check(report);
    expect(report.models[0].evaluated).toBe(0);
  });
});
