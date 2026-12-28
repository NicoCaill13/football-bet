import { Instant } from '../shared/instant';
import {
  baselineVerdict,
  calibrationCurve,
  challengerVerdict,
  driftVerdict,
  exclusionReason,
  FinalResult,
  ScoredForecast,
  scoreForecast,
  summarizeMarket,
} from './published-evaluation';

const KICKOFF = 1_000_000 as Instant;
const FINAL: FinalResult = {
  kind: 'REGULATION_FINAL',
  eligibleForEvaluation: true,
};
const FORECAST = {
  homeWin: 0.5,
  draw: 0.3,
  awayWin: 0.2,
  over25: 0.6,
  under25: 0.4,
  bttsYes: 0.5,
  bttsNo: 0.5,
};

describe('exclusionReason', () => {
  const reason = (
    changes: Partial<Parameters<typeof exclusionReason>[0]> = {},
  ) =>
    exclusionReason({
      predictedKickoffAt: KICKOFF,
      latestSchedule: { status: 'SCHEDULED', scheduledKickoffAt: KICKOFF },
      latestResult: FINAL,
      now: (KICKOFF + 1) as Instant,
      ...changes,
    });
  const moved = {
    status: 'SCHEDULED',
    scheduledKickoffAt: (KICKOFF + 1) as Instant,
  } as const;

  it('keeps a played match with an eligible final result', () => {
    expect(reason()).toBeNull();
    expect(reason({ now: KICKOFF })).toBeNull();
  });

  it.each(['POSTPONED', 'SUSPENDED', 'CANCELLED'] as const)(
    'excludes a %s match, before any other reason',
    (status) => {
      const latestSchedule = { ...moved, status };
      expect(reason({ latestSchedule, latestResult: null })).toBe(
        'NOT_SCHEDULED',
      );
    },
  );

  it('excludes a moved match, even before its new kickoff', () => {
    expect(reason({ latestSchedule: moved, now: KICKOFF })).toBe(
      'SCHEDULE_CHANGED',
    );
  });

  it('separates a match to come from a missing result', () => {
    const latestResult = null;
    expect(reason({ latestResult, now: (KICKOFF - 1) as Instant })).toBe(
      'NOT_KICKED_OFF',
    );
    expect(reason({ latestResult })).toBe('AWAITING_RESULT');
  });

  it.each<FinalResult>([
    { kind: 'ADMINISTRATIVE_AWARD', eligibleForEvaluation: true },
    { kind: 'ABANDONED', eligibleForEvaluation: false },
    { kind: 'REGULATION_FINAL', eligibleForEvaluation: false },
  ])('excludes an ineligible result (%o)', (latestResult) => {
    expect(reason({ latestResult })).toBe('NOT_ELIGIBLE');
  });
});

describe('scoreForecast', () => {
  const score = (
    market: Parameters<typeof scoreForecast>[0],
    changes: Partial<Parameters<typeof scoreForecast>[1]> = {},
  ) =>
    scoreForecast(market, {
      forecast: FORECAST,
      baseline: null,
      homeGoals: 2,
      awayGoals: 0,
      block: 'W1',
      ...changes,
    });

  it('scores the three markets by hand', () => {
    const result = score('MATCH_RESULT')!;
    expect(result.logLoss).toBeCloseTo(Math.LN2, 12);
    expect(result.brier).toBeCloseTo(0.25 + 0.09 + 0.04, 12);
    expect(result.expectedLogLoss).toBeCloseTo(1.0296530140645737, 12);
    expect([result.outcome, result.accuracy]).toEqual([0, 1]);
    const goals = score('OVER_UNDER_2_5')!;
    expect(goals.logLoss).toBeCloseTo(-Math.log(0.4), 12);
    expect(goals.brier).toBeCloseTo(0.36, 12);
    expect([goals.outcome, goals.accuracy]).toEqual([1, 0]);
  });

  it('splits the accuracy between tied outcomes', () => {
    expect(score('BTTS')!.accuracy).toBe(0.5);
    const third = 1 / 3;
    const forecast = { homeWin: third, draw: third, awayWin: third };
    expect(score('MATCH_RESULT', { forecast })!.accuracy).toBeCloseTo(third);
  });

  it('gives nothing on a market the model does not forecast', () => {
    const forecast = { homeWin: 0.5, draw: 0.3, awayWin: 0.2 };
    expect(score('BTTS', { forecast })).toBeNull();
    expect(score('OVER_UNDER_2_5', { forecast })).toBeNull();
  });

  it('applies the baseline to every market', () => {
    const baseline = { ...FORECAST, homeWin: 0.4, under25: 0.5, bttsNo: 0.6 };
    expect(score('MATCH_RESULT', { baseline })!.baselineLogLoss).toBeCloseTo(
      -Math.log(0.4),
    );
    expect(score('OVER_UNDER_2_5', { baseline })!.baselineLogLoss).toBeCloseTo(
      -Math.log(0.5),
    );
    expect(score('BTTS', { baseline })!.baselineLogLoss).toBeCloseTo(
      -Math.log(0.6),
    );
  });

  it('stays finite at p = 1', () => {
    const forecast = { ...FORECAST, over25: 1e-300, under25: 1 };
    const s = score('OVER_UNDER_2_5', { forecast })!;
    expect(s.logLoss).toBeCloseTo(0);
    expect(s.expectedLogLoss).toBeCloseTo(0);
  });

  it.each([
    ['observed', { ...FORECAST, homeWin: 0, draw: 0.8 }],
    ['not observed', { ...FORECAST, awayWin: 0, draw: 0.5 }],
    ['not a number', { ...FORECAST, homeWin: NaN }],
  ])('refuses a null or invalid probability (%s)', (_label, forecast) => {
    expect(() => score('MATCH_RESULT', { forecast })).toThrow(
      'Probabilities outside (0, 1] on MATCH_RESULT',
    );
  });

  it('ignores a baseline with an outcome never seen', () => {
    const baseline = { ...FORECAST, bttsYes: 1, bttsNo: 0 };
    expect(score('BTTS', { baseline })!.baselineLogLoss).toBeNull();
    expect(score('MATCH_RESULT', { baseline })!.baselineLogLoss).not.toBeNull();
  });
});

describe('summarizeMarket and verdicts', () => {
  const forecast = (changes: Partial<ScoredForecast> = {}): ScoredForecast => ({
    block: 'W1',
    probabilities: [0.6, 0.4],
    outcome: 0,
    logLoss: 0.5,
    brier: 0.16,
    expectedLogLoss: 0.6,
    accuracy: 1,
    baselineLogLoss: 0.7,
    ...changes,
  });

  it('gives null without any forecast, and no NaN on a single week', () => {
    expect(summarizeMarket([])).toBeNull();
    const s = summarizeMarket([forecast(), forecast({ logLoss: 0.7 })])!;
    expect(s).toMatchObject({ count: 2, weeks: 1, accuracy: 1 });
    expect(s.logLoss).toBeCloseTo(0.6);
    expect(s.gain.meanDifference).toBeCloseTo(-0.1);
    expect([s.gain.standardError, s.gain.z]).toEqual([null, null]);
    expect(JSON.stringify(s)).not.toMatch(/NaN|Infinity/);
  });

  it('compares only the forecasts that have a baseline', () => {
    const s = summarizeMarket([
      forecast(),
      forecast({ baselineLogLoss: null }),
    ])!;
    expect([s.count, s.gain.count]).toEqual([2, 1]);
    const none = summarizeMarket([forecast({ baselineLogLoss: null })])!;
    expect(none.baselineLogLoss).toBeNull();
    expect(none.gain.meanDifference).toBeNull();
    expect(none.verdict).toBe('SAMPLE_TOO_SMALL');
  });

  const paired = (count: number, blocks: number, z: number | null) => ({
    count,
    blocks,
    z,
    meanDifference: 0,
    standardError: 1,
  });

  it('needs 100 matches and 8 weeks for any verdict', () => {
    for (const small of [paired(99, 8, -5), paired(100, 7, 5)]) {
      expect(baselineVerdict(small)).toBe('SAMPLE_TOO_SMALL');
      expect(driftVerdict(small)).toBe('SAMPLE_TOO_SMALL');
    }
  });

  it.each([
    [-2, 'BETTER_THAN_BASELINE', 'NO_DRIFT_DETECTED'],
    [-1.99, 'INCONCLUSIVE', 'NO_DRIFT_DETECTED'],
    [null, 'INCONCLUSIVE', 'NO_DRIFT_DETECTED'],
    [2, 'WORSE_THAN_BASELINE', 'DRIFT_DETECTED'],
  ])('z = %s: %s, %s', (z, baseline, drift) => {
    expect(baselineVerdict(paired(100, 8, z))).toBe(baseline);
    expect(driftVerdict(paired(100, 8, z))).toBe(drift);
  });

  it('counts a two-way market once per match, and keeps empty bins null', () => {
    const curve = calibrationCurve([forecast(), forecast({ outcome: 1 })]);
    expect(curve[6]).toMatchObject({ count: 2, observedFrequency: 0.5 });
    expect(curve[4]).toMatchObject({ count: 0, meanPredicted: null });
    const three = calibrationCurve([
      forecast({ probabilities: [0.5, 0.3, 0.2], outcome: 2 }),
    ]);
    expect(three.reduce((s, b) => s + b.count, 0)).toBe(3);
  });
});

describe('challengerVerdict', () => {
  const gap = (z: number | null, count = 100, blocks = 8) =>
    challengerVerdict({
      count,
      blocks,
      meanDifference: z,
      standardError: 1,
      z,
    });

  it('stays silent under 100 matches or 8 weeks', () => {
    expect(gap(-9, 99)).toBe('SAMPLE_TOO_SMALL');
    expect(gap(-9, 100, 7)).toBe('SAMPLE_TOO_SMALL');
  });

  it('names the better model only on a clear gap', () => {
    expect(gap(-9)).toBe('CHALLENGER_BETTER');
    expect(gap(9)).toBe('REFERENCE_BETTER');
    expect(gap(0.5)).toBe('INCONCLUSIVE');
    expect(gap(null)).toBe('INCONCLUSIVE');
  });
});
