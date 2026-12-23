import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import {
  PublicationReader,
  PublishedPrediction,
} from '../ports/publication-store';
import { restitutePredictions } from './restitute-predictions';

const MINUTE = 60_000;
const KICKOFF = Date.UTC(2026, 11, 26, 20, 0);
const at = (ms: number): Instant => instantFromEpochMs(ms);

const published: PublishedPrediction = {
  predictionId: 'p1',
  manifestSha256: 'm'.repeat(64),
  competitionCode: 'L1',
  homeTeam: 'A',
  awayTeam: 'B',
  model: 'POISSON',
  decisionAt: at(KICKOFF - 2 * 1440 * MINUTE),
  lockAt: at(KICKOFF - 5 * MINUTE),
  scheduleVersionId: 'v1',
  latestScheduleVersionId: 'v1',
  latestSchedule: {
    scheduledKickoffAt: at(KICKOFF),
    kickoffPrecision: 'EXACT_TIME',
    status: 'SCHEDULED',
    isConfirmed: true,
  },
  probabilities: { homeWin: 0.5, draw: 0.3, awayWin: 0.2 },
};

/** Reader whose clock advances between the first and the last read. */
function reader(
  clocks: number[],
  rows: PublishedPrediction[],
): PublicationReader {
  let i = 0;
  return {
    databaseNow: () =>
      Promise.resolve(at(clocks[Math.min(i++, clocks.length - 1)])),
    listLatestPublished: () => Promise.resolve(rows),
    coverage: () => Promise.resolve([]),
    pendingIdentities: () => Promise.resolve({ FOOTBALL_DATA_ORG: 15 }),
  };
}

const run = (clocks: number[], rows = [published]) =>
  restitutePredictions({
    reader: reader(clocks, rows),
    windowDays: 8,
    lookbackDays: 1,
    lockBeforeKickoffMinutes: 5,
  });

describe('restitutePredictions', () => {
  it('returns probabilities strictly before lockAt', async () => {
    const r = await run([KICKOFF - 60 * MINUTE]);
    expect(r.predictions[0]).toMatchObject({
      status: 'ACTIVE',
      probabilities: published.probabilities,
    });
    expect(r.pendingIdentities).toEqual({ FOOTBALL_DATA_ORG: 15 });
  });

  it('checks the lock with the clock read after the rows, never the first one', async () => {
    const r = await run([KICKOFF - 6 * MINUTE, KICKOFF - 5 * MINUTE]);
    expect(r.checkedAt).toBe(KICKOFF - 5 * MINUTE);
    expect(r.predictions[0]).toMatchObject({
      status: 'EXPIRED',
      probabilities: null,
    });
  });

  it('hides probabilities of a superseded or withdrawn prediction', async () => {
    const superseded = { ...published, latestScheduleVersionId: 'v2' };
    const postponed = {
      ...published,
      predictionId: 'p2',
      latestSchedule: {
        ...published.latestSchedule,
        status: 'POSTPONED' as const,
      },
    };
    const r = await run([KICKOFF - 60 * MINUTE], [superseded, postponed]);
    expect(r.predictions.map((p) => [p.status, p.probabilities])).toEqual([
      ['SUPERSEDED', null],
      ['WITHDRAWN', null],
    ]);
  });
});
