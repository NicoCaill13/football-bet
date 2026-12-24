import { createHash } from 'node:crypto';
import { day, league, match } from '../../../test/support/synthetic-world';
import { CompetitionNotForecastableError } from '../../domain/competition/competition-catalog';
import {
  buildLeagueTimeline,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { NationalStrengths } from '../../domain/model/national-strengths';
import {
  Instant,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from '../../domain/shared/instant';
import { ok } from '../../domain/shared/result';
import { runContinental, variantKey } from '../continental/continental-model';
import { FROZEN_UCL_VARIANT } from '../continental/evaluate-continental';
import { ManifestRecord } from '../ports/backtest-store';
import { PublicationRequest } from '../ports/publication-store';
import {
  predictContinentalUpcoming,
  UCL_PREDICT_CONFIG,
} from './predict-continental-upcoming';
import { DEFAULT_PREDICT_UPCOMING_CONFIG } from './predict-upcoming';

const CODES = ['L1', 'LL', 'PPL'];
const clubs = (p: string) =>
  Array.from({ length: 6 }, (_, i) => `${p}${i + 1}`);
const T = day(2025, 45);
const config = {
  ...UCL_PREDICT_CONFIG,
  strengthLeagues: CODES,
  openLeagues: ['L1', 'LL'],
  minimumEffectiveSampleSize: 3,
};

/** The whole history was collected the day before T, long after the matches were played. */
const collected = (
  r: LeagueMatchRecord,
  at = (T - MS_PER_DAY) as Instant,
): LeagueMatchRecord => ({
  ...r,
  schedule: { ...r.schedule, collectedAt: at },
  result: r.result && { ...r.result, collectedAt: at },
});
const domestic = new Map(
  CODES.map((c) => [
    c,
    [2024, 2025]
      .flatMap((y) => league(c, y, clubs(c)))
      .map((r) =>
        r.schedule.scheduledKickoffAt < T ? r : { ...r, result: null },
      )
      .map((r) => collected(r)),
  ]),
);
const cup = [22, 27, 32, 37, 42].flatMap((d, round) =>
  [
    ['L1', 'LL'],
    ['LL', 'PPL'],
    ['PPL', 'L1'],
  ].flatMap(([h, a], k) =>
    [0, 1].map((i) =>
      collected(
        match(
          `cup-${round}-${k}-${i}`,
          2024,
          `${h}${((round + i) % 6) + 1}`,
          `${a}${((round + 2 * i + 1) % 6) + 1}`,
          day(2024, d),
          [(round + k + i) % 4, (round * k + i) % 3],
        ),
      ),
    ),
  ),
);
const upcoming = (id: string, home: string, away: string, kickoff: number) =>
  collected(match(id, 2025, home, away, kickoff as Instant, null));
const target = upcoming('open', 'L11', 'LL2', T + 2 * MS_PER_DAY);

async function run(cupRecords: LeagueMatchRecord[], over = {}) {
  const requests: PublicationRequest[] = [];
  const manifests: ManifestRecord[] = [];
  const loaded: string[] = [];
  const report = await predictContinentalUpcoming({
    source: {
      loadLeague: (code) => {
        loaded.push(code);
        return Promise.resolve({
          competitionCode: code,
          records: code === 'UCL' ? cupRecords : domestic.get(code)!,
          versionEntries: [`${code}-v`],
          artifactIds: [],
          artifactSha256: [],
        });
      },
    },
    predictions: {
      saveManifest: (m) => {
        manifests.push(m);
        return Promise.resolve('manifest');
      },
      savePredictions: () => Promise.reject(new Error('not used')),
    },
    publications: {
      databaseNow: () => Promise.resolve(T),
      publishedScheduleVersions: () => Promise.resolve(new Set<string>()),
      publish: (r) => {
        requests.push(r);
        return Promise.resolve(ok({ predictionId: 'p', lockAt: T }));
      },
    },
    hasher: {
      sha256: (s) => createHash('sha256').update(s).digest('hex'),
    },
    engineVersion: 'test',
    config: { ...config, ...over },
  });
  return { requests, manifests, loaded, run: report.competitions[0] };
}

describe('predictContinentalUpcoming', () => {
  it('publishes a match between two open leagues under a PRE_MATCH manifest', async () => {
    const r = await run([...cup, target]);
    expect(r.requests).toHaveLength(1);
    expect(r.requests[0]).toMatchObject({
      matchId: 'open',
      model: 'POISSON',
      scopeKey: 'competition=UCL;perimeter=PRODUCTION',
      decisionAt: T,
    });
    expect(r.manifests[0].runKind).toBe('PRE_MATCH');
    expect(r.manifests[0].modelVersion).not.toBe('');
  });

  it('gives exactly the forecast of the evaluated model', async () => {
    const strengths = new NationalStrengths(
      CODES.map((code) => ({
        code,
        timeline: buildLeagueTimeline(
          domestic.get(code)!.map((r) => collected(r, 0 as Instant)),
          'ESTIMATED_SIMULATION',
        ),
      })),
      { ...config.national, minimumEffectiveSampleSize: 3 },
    );
    const evaluated = runContinental({
      records: [
        ...cup,
        {
          ...target,
          result: cup[0].result,
          eligibleForEvaluation: true,
        },
      ],
      mode: 'ESTIMATED_SIMULATION',
      strengths,
      leagueCodes: CODES,
      minimumLeagueLinks: config.minimumLeagueLinks,
      trainingHorizonMinutes: 10,
      horizonMinutes: (2 * MS_PER_DAY) / MS_PER_MINUTE,
      targetSeasons: new Set(['2025-2026']),
      variants: [FROZEN_UCL_VARIANT!],
    });
    const { requests } = await run([...cup, target]);
    expect(evaluated.rows[0].trainingMatches).toBe(30);
    expect(requests[0].probabilities).toEqual(
      evaluated.rows[0].variants[variantKey(FROZEN_UCL_VARIANT!)].poisson,
    );
  });

  it('skips context and uncovered clubs with a reason, without publishing', async () => {
    const r = await run([
      ...cup,
      upcoming('context', 'L11', 'PPL2', T + MS_PER_DAY),
      upcoming('uncovered', 'L11', 'nowhere', T + MS_PER_DAY),
    ]);
    expect(r.requests).toEqual([]);
    expect(r.run).toMatchObject({
      inWindow: 2,
      published: 0,
      skipped: { CONTEXT_LEAGUE_NOT_OPEN: 1, LEAGUE_NOT_COVERED: 1 },
    });
  });

  it.each([
    ['before', 5 * MS_PER_MINUTE + 1, 1, {}],
    ['at', 5 * MS_PER_MINUTE, 0, { LOCKED: 1 }],
    ['after', 5 * MS_PER_MINUTE - 1, 0, { LOCKED: 1 }],
  ])('%s lockAt', async (_, delay, published, skipped) => {
    const r = await run([...cup, upcoming('m', 'L11', 'LL2', T + delay)]);
    expect(r.requests).toHaveLength(published);
    expect(r.run).toMatchObject({ published, skipped });
  });

  it('ignores what was collected after T', async () => {
    const late = match('late', 2024, 'L11', 'LL1', day(2024, 47), [9, 0]);
    const a = await run([...cup, collected(late, (T + 1) as Instant), target]);
    const b = await run([...cup, target]);
    expect(a.requests).toEqual(b.requests);
    // The same result collected before T does change the forecast.
    const c = await run([...cup, collected(late), target]);
    expect(c.requests[0].probabilities).not.toEqual(
      b.requests[0].probabilities,
    );
  });

  it.each(['UEL', 'UECL', 'PPL', 'L1'])(
    'refuses %s before reading any data',
    async (competition) => {
      await expect(run([], { competition })).rejects.toThrow(
        CompetitionNotForecastableError,
      );
    },
  );

  it('refuses to open a context league', async () => {
    await expect(run([], { openLeagues: ['L1', 'PPL'] })).rejects.toThrow(
      CompetitionNotForecastableError,
    );
  });

  it('ships with the five domestic leagues open and the shared lock policy', () => {
    expect(UCL_PREDICT_CONFIG.openLeagues).toEqual(
      DEFAULT_PREDICT_UPCOMING_CONFIG.competitions,
    );
    expect(UCL_PREDICT_CONFIG.policy.lockBeforeKickoffMinutes).toBe(5);
    expect(UCL_PREDICT_CONFIG.variant).toEqual({
      effects: 'SYMMETRIC',
      kappa: 0.1,
      halfLifeDays: 730,
    });
  });
});
