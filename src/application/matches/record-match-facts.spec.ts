import { ScheduleFacts } from '../../domain/history/versioning';
import { ArtifactId, MatchId } from '../../domain/shared/ids';
import { instantFromEpochMs } from '../../domain/shared/instant';
import { HistoryUnitOfWork, StoredMatchState } from '../ports/history-store';
import { MatchRecording, recordMatchFacts } from './record-match-facts';

const KICKOFF = Date.UTC(2025, 7, 16, 19, 0);
const COLLECTED = instantFromEpochMs(Date.UTC(2026, 0, 5, 9, 0));
const iso = (ms: number) => new Date(ms).toISOString();

const schedule = (kickoff = KICKOFF): ScheduleFacts => ({
  scheduledKickoffAt: instantFromEpochMs(kickoff),
  kickoffPrecision: 'EXACT_TIME',
  status: 'SCHEDULED',
  isConfirmed: true,
  isNeutralVenue: false,
});
const score = (homeGoals: number, wentBeyondRegulation = false) => ({
  facts: { kind: 'REGULATION_FINAL' as const, homeGoals, awayGoals: 0 },
  wentBeyondRegulation,
});
const NEW_MATCH: StoredMatchState = {
  matchId: 'm' as MatchId,
  latestSchedule: null,
  latestResult: null,
  latestEligibility: null,
  scheduleArtifacts: new Set(),
  resultArtifacts: new Set(),
  latestPrices: new Map(),
  snapshotArtifactKeys: new Set(),
};
const STORED: StoredMatchState = {
  ...NEW_MATCH,
  latestSchedule: { version: 1, facts: schedule() },
  latestResult: { version: 1, facts: score(1).facts },
};

async function record(over: Partial<MatchRecording>) {
  const uow = {
    insertScheduleVersion: jest.fn().mockResolvedValue(undefined),
    insertResultVersion: jest.fn().mockResolvedValue('r'),
    insertEligibilityVersion: jest.fn().mockResolvedValue(undefined),
  };
  const outcome = await recordMatchFacts(uow as unknown as HistoryUnitOfWork, {
    match: NEW_MATCH,
    facts: { schedule: schedule(), result: score(1) },
    artifactId: 'a' as ArtifactId,
    collectedAt: COLLECTED,
    reconstructed: true,
    ...over,
  });
  const s = uow.insertScheduleVersion.mock.calls[0]?.[0];
  const r = uow.insertResultVersion.mock.calls[0]?.[0];
  return {
    outcome,
    uow,
    schedule: s && [s.version, s.availabilityQuality, iso(s.availableAt)],
    result: r && [
      r.version,
      r.resultAvailabilityQuality,
      iso(r.resultAvailableAt),
    ],
  };
}

describe('recordMatchFacts', () => {
  it('estimates the availability of the first versions of a reconstructed match', async () => {
    const r = await record({});
    expect(r.schedule).toEqual([1, 'ESTIMATED', '2025-08-09T19:00:00.000Z']);
    expect(r.result).toEqual([1, 'ESTIMATED', '2025-08-16T21:30:00.000Z']);
    expect(r.outcome).toMatchObject({ resultCorrected: false, notes: [] });
  });

  it('never backdates a correction, even on a reconstructed match', async () => {
    const r = await record({
      match: STORED,
      facts: { schedule: schedule(KICKOFF + 3_600_000), result: score(2) },
    });
    expect(r.schedule).toEqual([2, 'OBSERVED', iso(COLLECTED)]);
    expect(r.result).toEqual([2, 'OBSERVED', iso(COLLECTED)]);
    expect(r.outcome.kickoffChanged).toBe(true);
    expect(r.outcome.notes).toEqual([
      { code: 'RESULT_DIFFERS_FROM_STORED', detail: '1-0 -> 2-0' },
    ]);
  });

  it.each([
    ['a match collected in real time', { reconstructed: false }],
    [
      'a match that went beyond regulation',
      { facts: { schedule: schedule(), result: score(1, true) } },
    ],
  ])('uses the collection instant for %s', async (_, over) => {
    const r = await record(over);
    expect(r.result).toEqual([1, 'OBSERVED', iso(COLLECTED)]);
  });

  it('writes nothing for identical facts or an artifact already applied', async () => {
    const same = await record({ match: STORED });
    const replay = await record({
      match: {
        ...STORED,
        scheduleArtifacts: new Set(['a']),
        resultArtifacts: new Set(['a']),
      },
      facts: { schedule: schedule(KICKOFF + 1), result: score(3) },
    });
    for (const r of [same, replay]) {
      expect([r.schedule, r.result]).toEqual([undefined, undefined]);
      expect(r.uow.insertEligibilityVersion).not.toHaveBeenCalled();
    }
  });

  it('keeps a manual eligibility decision when the result changes', async () => {
    const r = await record({
      match: {
        ...STORED,
        latestEligibility: { version: 1, decidedBy: 'MANUAL' },
      },
      facts: { schedule: schedule(), result: score(2) },
    });
    expect(r.uow.insertEligibilityVersion).not.toHaveBeenCalled();
    expect(r.outcome.notes.map((n) => n.code)).toEqual([
      'RESULT_DIFFERS_FROM_STORED',
      'MANUAL_ELIGIBILITY_KEPT',
    ]);
  });
});
