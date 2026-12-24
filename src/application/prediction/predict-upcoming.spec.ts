import { createHash } from 'node:crypto';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { err, ok } from '../../domain/shared/result';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource } from '../ports/league-data-source';
import { ManifestRecord, PredictionStore } from '../ports/prediction-store';
import {
  PublicationRequest,
  PublicationStore,
} from '../ports/publication-store';
import { CompetitionNotForecastableError } from '../../domain/competition/competition-catalog';
import {
  DEFAULT_PREDICT_UPCOMING_CONFIG,
  predictUpcoming,
} from './predict-upcoming';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const T = instantFromEpochMs(Date.UTC(2026, 11, 23, 12, 0));
const at = (ms: number): Instant => instantFromEpochMs(ms);
const hasher: Hasher = {
  sha256: (s) => createHash('sha256').update(s).digest('hex'),
};

function record(
  id: string,
  home: string,
  away: string,
  kickoff: number,
  goals: [number, number] | null = null,
  schedule: Partial<LeagueMatchRecord['schedule']> = {},
): LeagueMatchRecord {
  return {
    matchId: id,
    seasonLabel: '2026-2027',
    homeTeamId: home,
    awayTeamId: away,
    schedule: {
      versionId: `${id}-s1`,
      scheduledKickoffAt: at(kickoff),
      kickoffPrecision: 'EXACT_TIME',
      isNeutralVenue: false,
      status: 'SCHEDULED',
      isConfirmed: true,
      collectedAt: at(T - 200 * DAY),
      availableAt: at(T - 200 * DAY),
      availabilityQuality: 'OBSERVED',
      ...schedule,
    },
    result: goals && {
      homeGoals: goals[0],
      awayGoals: goals[1],
      collectedAt: at(kickoff + 150 * MINUTE),
      availableAt: at(kickoff + 120 * MINUTE),
      availabilityQuality: 'OBSERVED',
    },
    eligibleForGoalModel: true,
    eligibleForRating: true,
    eligibleForEvaluation: true,
  };
}

/** 6 teams, 4 double round robins over the past 150 days, then upcoming fixtures. */
function league(): LeagueMatchRecord[] {
  const teams = ['t1', 't2', 't3', 't4', 't5', 't6'];
  const out: LeagueMatchRecord[] = [];
  let n = 0;
  for (let rep = 0; rep < 4; rep++) {
    for (const h of teams) {
      for (const a of teams) {
        if (h === a) continue;
        const kickoff = T - 150 * DAY + n * 1.2 * DAY;
        out.push(
          record(`p${n}`, h, a, kickoff, [(n * 7) % 4, (n * 5 + 1) % 3]),
        );
        n++;
      }
    }
  }
  out.push(
    record('ok', 't1', 't2', T + 2 * DAY),
    record('provisional', 't3', 't4', T + 3 * DAY, null, {
      isConfirmed: false,
    }),
    record('locked', 't5', 't6', T + 4 * MINUTE),
    record('beyond', 't2', 't1', T + 9 * DAY),
    record('late-schedule', 't4', 't3', T + 2 * DAY, null, {
      collectedAt: at(T + MINUTE),
    }),
    record('promoted', 'z1', 't1', T + 5 * DAY),
  );
  return out;
}

function harness(
  published: ReadonlySet<string> = new Set(),
  guardRejects = false,
) {
  const requests: PublicationRequest[] = [];
  const manifests: ManifestRecord[] = [];
  const source: LeagueDataSource = {
    loadLeague: (code) =>
      Promise.resolve({
        competitionCode: code,
        records: code === 'L1' ? league() : [],
        versionEntries: [`${code}-v`],
        artifactIds: [`${code}-a`],
        artifactSha256: [`${code}-sha`],
      }),
  };
  const predictions: PredictionStore = {
    saveManifest: (m) => {
      manifests.push(m);
      return Promise.resolve('manifest-1');
    },
    savePredictions: () => Promise.reject(new Error('not used')),
  };
  const publications: PublicationStore = {
    databaseNow: () => Promise.resolve(T),
    publishedScheduleVersions: () => Promise.resolve(published),
    publish: (request) => {
      requests.push(request);
      return Promise.resolve(
        !guardRejects
          ? ok({ predictionId: 'pred-1', lockAt: at(T + 2 * DAY - 5 * MINUTE) })
          : err('STALE_SCHEDULE'),
      );
    },
  };
  const run = () =>
    predictUpcoming({
      source,
      predictions,
      publications,
      hasher,
      engineVersion: 'test',
    });
  return { requests, manifests, run };
}

describe('predictUpcoming', () => {
  it('publishes only confirmed fixtures in the window, before lockAt, at the database T', async () => {
    const h = harness();
    const report = await h.run();
    expect(h.requests.map((r) => r.matchId)).toEqual(['ok']);
    const [request] = h.requests;
    expect(request.decisionAt).toBe(T);
    expect(request.model).toBe('POISSON');
    expect(request.scheduleVersionId).toBe('ok-s1');
    expect(request.scopeKey).toBe('competition=L1;perimeter=PRODUCTION');
    const p = request.probabilities;
    expect(p.homeWin + p.draw + p.awayWin).toBeCloseTo(1, 12);
    const l1 = report.competitions.find((c) => c.competitionCode === 'L1')!;
    expect(l1).toEqual({
      competitionCode: 'L1',
      inWindow: 5,
      published: 1,
      alreadyPublished: 0,
      skipped: {
        LOCKED: 1,
        NOT_CONFIRMED: 1,
        SCHEDULE_NOT_AVAILABLE: 1,
        INSUFFICIENT_EFFECTIVE_SAMPLE: 1,
      },
    });
    expect(report.decisionAt).toBe(T);
    expect(report.windowEndAt).toBe(T + 8 * DAY);
  });

  it('records a PRE_MATCH manifest, reproducible for the same code, config and data', async () => {
    const a = harness();
    const b = harness();
    await a.run();
    await b.run();
    expect(a.manifests[0].runKind).toBe('PRE_MATCH');
    expect(a.manifests[0].config).toBe(DEFAULT_PREDICT_UPCOMING_CONFIG);
    expect(a.manifests[0].manifestSha256).toBe(b.manifests[0].manifestSha256);
  });

  it('does not recompute a fixture already published on the same schedule version', async () => {
    const h = harness(new Set(['ok|ok-s1']));
    const report = await h.run();
    expect(h.requests).toEqual([]);
    expect(report.competitions[0].alreadyPublished).toBe(1);
  });

  it('reports a publication refused by the atomic guard instead of hiding it', async () => {
    const h = harness(new Set(), true);
    const report = await h.run();
    expect(h.requests).toHaveLength(1);
    expect(report.competitions[0].published).toBe(0);
    expect(report.competitions[0].skipped).toMatchObject({
      PUBLICATION_STALE_SCHEDULE: 1,
    });
  });

  it('refuses a context league before writing anything', async () => {
    await expect(
      predictUpcoming({
        source: { loadLeague: () => Promise.reject(new Error('not reached')) },
        predictions: {
          saveManifest: () => Promise.reject(new Error('not reached')),
          savePredictions: () => Promise.reject(new Error('not reached')),
        },
        publications: {
          databaseNow: () => Promise.reject(new Error('not reached')),
          publishedScheduleVersions: () =>
            Promise.reject(new Error('not reached')),
          publish: () => Promise.reject(new Error('not reached')),
        },
        hasher: { sha256: () => '' },
        engineVersion: 'test',
        config: {
          ...DEFAULT_PREDICT_UPCOMING_CONFIG,
          competitions: ['L1', 'PPL'],
        },
      }),
    ).rejects.toThrow(CompetitionNotForecastableError);
  });
});
