import { toIso } from '../../domain/shared/instant';
import { mapMatchesPayload } from './match-mapper';

const team = (id: number, name: string) => ({ id, name });
const match = (over: Record<string, unknown>) => ({
  id: 1,
  utcDate: '2027-01-02T16:00:00Z',
  status: 'TIMED',
  stage: 'REGULAR_SEASON',
  season: { startDate: '2026-08-22', endDate: '2027-05-29' },
  homeTeam: team(10, 'Synthetic Home FC'),
  awayTeam: team(20, 'Synthetic Away FC'),
  score: { duration: 'REGULAR', fullTime: { home: null, away: null } },
  ...over,
});

describe('football-data.org match mapping', () => {
  it('maps a timed fixture as a confirmed exact-time schedule without result', () => {
    const r = mapMatchesPayload({ matches: [match({})] }, 'REGULAR_SEASON');
    const o = r.observations[0];
    expect(o.kickoff.kickoffPrecision).toBe('EXACT_TIME');
    expect(toIso(o.kickoff.scheduledKickoffAt)).toBe(
      '2027-01-02T16:00:00.000Z',
    );
    expect(o.status).toBe('SCHEDULED');
    expect(o.isConfirmed).toBe(true);
    expect(o.result).toBeNull();
    expect(r.season).toEqual({
      startYear: 2026,
      startDate: '2026-08-22',
      endDate: '2027-05-29',
    });
  });

  it('keeps a SCHEDULED fixture unconfirmed (provisional slot)', () => {
    const r = mapMatchesPayload(
      { matches: [match({ status: 'SCHEDULED' })] },
      'REGULAR_SEASON',
    );
    expect(r.observations[0].isConfirmed).toBe(false);
  });

  it('drops live statuses and never stores them', () => {
    const r = mapMatchesPayload(
      {
        matches: [
          match({ id: 1, status: 'IN_PLAY' }),
          match({ id: 2, status: 'PAUSED' }),
          match({ id: 3, status: 'LIVE' }),
        ],
      },
      'REGULAR_SEASON',
    );
    expect(r.observations).toHaveLength(0);
    expect(r.anomalies.map((a) => a.code)).toEqual([
      'LIVE_STATUS_DROPPED',
      'LIVE_STATUS_DROPPED',
      'LIVE_STATUS_DROPPED',
    ]);
  });

  it('uses the 90-minute score, never extra time or penalties (real shape, checked on CL 2024)', () => {
    const r = mapMatchesPayload(
      {
        matches: [
          match({
            status: 'FINISHED',
            stage: 'LAST_16',
            score: {
              duration: 'PENALTY_SHOOTOUT',
              fullTime: { home: 1, away: 5 },
              regularTime: { home: 0, away: 1 },
              extraTime: { home: 0, away: 0 },
              penalties: { home: 1, away: 4 },
            },
          }),
          match({
            id: 2,
            status: 'FINISHED',
            score: { duration: 'REGULAR', fullTime: { home: 2, away: 2 } },
          }),
        ],
      },
      'REGULAR_SEASON',
    );
    expect(r.observations[0].result).toEqual({
      kind: 'REGULATION_FINAL',
      homeGoals: 0,
      awayGoals: 1,
      wentBeyondRegulation: true,
    });
    expect(r.observations[0].stageCode).toBe('LAST_16');
    expect(r.observations[1].result).toEqual({
      kind: 'REGULATION_FINAL',
      homeGoals: 2,
      awayGoals: 2,
      wentBeyondRegulation: false,
    });
    expect(r.observations[1].stageCode).toBe('REGULAR_SEASON');
  });

  it('reports a finished match without regulation score instead of guessing', () => {
    const r = mapMatchesPayload(
      {
        matches: [
          match({
            status: 'FINISHED',
            score: { duration: 'EXTRA_TIME', fullTime: { home: 2, away: 1 } },
          }),
        ],
      },
      'REGULAR_SEASON',
    );
    expect(r.anomalies.map((a) => a.code)).toContain('NO_REGULATION_SCORE');
    expect(r.observations.every((o) => o.result === null)).toBe(true);
  });

  it('skips knockout slots with undetermined teams', () => {
    const r = mapMatchesPayload(
      { matches: [match({ homeTeam: { id: null, name: null } })] },
      'REGULAR_SEASON',
    );
    expect(r.observations).toHaveLength(0);
    expect(r.anomalies[0].code).toBe('TEAMS_NOT_DETERMINED');
  });
});
