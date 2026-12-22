import { instantFromEpochMs, toIso } from '../shared/instant';
import {
  estimateScheduleAvailableAt,
  nextVersion,
  pricesChanged,
  resultChanged,
  ScheduleFacts,
  scheduleChanged,
} from './versioning';

const schedule: ScheduleFacts = {
  scheduledKickoffAt: instantFromEpochMs(Date.UTC(2019, 7, 9, 18, 45)),
  kickoffPrecision: 'EXACT_TIME',
  status: 'SCHEDULED',
  isConfirmed: true,
  isNeutralVenue: false,
};

describe('history versioning', () => {
  it('writes a first version and nothing for identical content', () => {
    expect(scheduleChanged(null, schedule)).toBe(true);
    expect(scheduleChanged(schedule, { ...schedule })).toBe(false);
    const result = {
      kind: 'REGULATION_FINAL',
      homeGoals: 1,
      awayGoals: 0,
    } as const;
    expect(resultChanged(null, result)).toBe(true);
    expect(resultChanged(result, { ...result })).toBe(false);
    expect(pricesChanged(null, { HOME_WIN: '2.1' })).toBe(true);
  });

  it('detects each changed field', () => {
    expect(
      scheduleChanged(schedule, {
        ...schedule,
        scheduledKickoffAt: instantFromEpochMs(Date.UTC(2019, 7, 9, 19, 0)),
      }),
    ).toBe(true);
    expect(
      scheduleChanged(schedule, { ...schedule, kickoffPrecision: 'DATE_ONLY' }),
    ).toBe(true);
    expect(
      scheduleChanged(schedule, { ...schedule, status: 'POSTPONED' }),
    ).toBe(true);
    const r = { kind: 'REGULATION_FINAL', homeGoals: 1, awayGoals: 1 } as const;
    expect(resultChanged(r, { ...r, awayGoals: 2 })).toBe(true);
    expect(resultChanged(r, { ...r, kind: 'ADMINISTRATIVE_AWARD' })).toBe(true);
  });

  it('compares prices as exact strings, including a missing outcome', () => {
    const p = { HOME_WIN: '2.1', DRAW: '3.4', AWAY_WIN: '3.6' };
    expect(pricesChanged(p, { ...p })).toBe(false);
    expect(pricesChanged(p, { ...p, DRAW: '3.45' })).toBe(true);
    expect(pricesChanged(p, { HOME_WIN: '2.1', DRAW: '3.4' })).toBe(true);
  });

  it('numbers versions from 1', () => {
    expect(nextVersion(null)).toBe(1);
    expect(nextVersion(3)).toBe(4);
  });

  it('estimates historical schedule availability at kickoff minus 7 days', () => {
    expect(
      toIso(estimateScheduleAvailableAt(schedule.scheduledKickoffAt)),
    ).toBe('2019-08-02T18:45:00.000Z');
  });
});
