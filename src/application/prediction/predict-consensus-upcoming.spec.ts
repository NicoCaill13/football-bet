import { createHash } from 'node:crypto';
import { day, league, match } from '../../../test/support/synthetic-world';
import * as dixonColes from '../../domain/model/dixon-coles';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import * as orderedLogit from '../../domain/model/ordered-logit';
import { Instant } from '../../domain/shared/instant';
import { err, ok } from '../../domain/shared/result';
import { ManifestRecord } from '../ports/prediction-store';
import { PublicationRequest } from '../ports/publication-store';
import {
  CONSENSUS_PREDICT_CONFIG,
  predictConsensusUpcoming,
  runInObservation,
} from './predict-consensus-upcoming';
import { predictUpcoming } from './predict-upcoming';

jest.mock('../../domain/model/dixon-coles', () => ({
  ...jest.requireActual<typeof dixonColes>('../../domain/model/dixon-coles'),
}));
jest.mock('../../domain/model/ordered-logit', () => ({
  ...jest.requireActual<typeof orderedLogit>(
    '../../domain/model/ordered-logit',
  ),
}));

const CLUBS = ['a', 'b', 'c', 'd', 'e', 'f'];
const KICKOFF = day(2026, 22);
const T = (KICKOFF - 2 * 86_400_000) as Instant;
const collected = (r: LeagueMatchRecord): LeagueMatchRecord => ({
  ...r,
  schedule: { ...r.schedule, collectedAt: day(2020, 0) },
  result: r.result && { ...r.result, collectedAt: day(2020, 0) },
});
const records = [
  ...league('L1', 2024, CLUBS),
  ...league('L1', 2025, CLUBS),
  ...league('L1', 2026, CLUBS).filter((r) => r.schedule.scheduledKickoffAt < T),
  match('next', 2026, 'a', 'b', KICKOFF, null),
  match('newcomer', 2026, 'z', 'b', KICKOFF, null),
].map(collected);

function harness(options: { failingWrite?: number; done?: string[] } = {}) {
  const requests: PublicationRequest[] = [];
  const manifests: ManifestRecord[] = [];
  const deps = {
    source: {
      loadLeague: (code: string) =>
        Promise.resolve({
          competitionCode: code,
          records: code === 'L1' ? records : [],
          versionEntries: [`${code}-v`],
          artifactIds: [`${code}-a`],
          artifactSha256: [`${code}-sha`],
        }),
    },
    predictions: {
      saveManifest: (m: ManifestRecord) => {
        manifests.push(m);
        return Promise.resolve(`manifest-${manifests.length}`);
      },
      savePredictions: () => Promise.reject(new Error('not used')),
    },
    publications: {
      databaseNow: () => Promise.resolve(T),
      publishedScheduleVersions: () => Promise.resolve(new Set(options.done)),
      publish: (r: PublicationRequest) => {
        if (requests.length === options.failingWrite)
          return Promise.reject(new Error('write refused'));
        requests.push(r);
        return Promise.resolve(ok({ predictionId: 'p', lockAt: KICKOFF }));
      },
    },
    hasher: {
      sha256: (t: string) => createHash('sha256').update(t).digest('hex'),
    },
    engineVersion: 'test',
  };
  const both = async () => {
    await predictUpcoming(deps);
    return runInObservation(() => predictConsensusUpcoming(deps));
  };
  const of = (model: string) => requests.filter((r) => r.model === model);
  return { deps, manifests, both, of };
}

async function poissonAlone() {
  const h = harness();
  await predictUpcoming(h.deps);
  return h.of('POISSON');
}

describe('predictConsensusUpcoming', () => {
  afterEach(() => jest.restoreAllMocks());

  it('publishes the consensus next to Poisson, under its own manifest', async () => {
    const h = harness();
    const run = await h.both();
    if (run.status !== 'COMPLETED') throw new Error(run.cause);
    expect(h.of('POISSON')).toEqual(await poissonAlone());
    const [request, ...others] = h.of('CONSENSUS_INDEPENDENT');
    expect(others).toEqual([]);
    expect(request).toMatchObject({
      matchId: 'next',
      manifestId: 'manifest-2',
      decisionAt: T,
    });
    expect(request.probabilities).not.toEqual(h.of('POISSON')[0].probabilities);
    expect(h.manifests[1].config).toBe(CONSENSUS_PREDICT_CONFIG);
    expect(h.manifests[1].manifestSha256).not.toBe(
      h.manifests[0].manifestSha256,
    );
    expect(run.competitions.map((c) => c.competitionCode)).toEqual([
      'L1',
      'LL',
      'PL',
      'SA',
      'BUN',
    ]);
    expect(run.competitions[0].skipped).toEqual({
      INSUFFICIENT_EFFECTIVE_SAMPLE: 1,
    });
  });

  it('does not publish the same schedule version twice', async () => {
    const h = harness({ done: ['next|next-s'] });
    const run = await predictConsensusUpcoming(h.deps);
    expect(h.of('CONSENSUS_INDEPENDENT')).toEqual([]);
    expect(run.competitions[0].alreadyPublished).toBe(1);
  });

  it.each([
    [
      'DIXON_COLES_UNAVAILABLE',
      () =>
        jest
          .spyOn(dixonColes, 'estimateRho')
          .mockReturnValue(err('NOT_CONVERGED')),
    ],
    [
      'ELO_CALIBRATION_NOT_CONVERGED',
      () =>
        jest
          .spyOn(orderedLogit, 'fitOrderedLogit')
          .mockReturnValue(err('NOT_CONVERGED')),
    ],
  ])('%s: no consensus, Poisson unchanged', async (reason, breakMember) => {
    const reference = await poissonAlone();
    breakMember();
    const h = harness();
    const run = await h.both();
    if (run.status !== 'COMPLETED') throw new Error(run.cause);
    expect(run.competitions[0].skipped).toMatchObject({ [reason]: 1 });
    expect(h.of('CONSENSUS_INDEPENDENT')).toEqual([]);
    expect(h.of('POISSON')).toEqual(reference);
  });

  it('a global failure is reported with its cause, Poisson unchanged', async () => {
    const h = harness({ failingWrite: 1 });
    expect(await h.both()).toEqual({
      status: 'FAILED',
      cause: 'write refused',
    });
    expect(h.of('POISSON')).toEqual(await poissonAlone());
  });
});
