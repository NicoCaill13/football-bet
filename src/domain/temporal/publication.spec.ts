import { Instant, instantFromEpochMs } from '../shared/instant';
import { ScheduleForPublication } from './lock';
import {
  checkRestitution,
  decidePublication,
  PublicationPolicy,
} from './publication';

const at = (h: number, m: number, s = 0, ms = 0): Instant =>
  instantFromEpochMs(Date.UTC(2026, 11, 26, h, m, s, ms));

const schedule: ScheduleForPublication = {
  scheduledKickoffAt: at(16, 0),
  kickoffPrecision: 'EXACT_TIME',
  status: 'SCHEDULED',
  isConfirmed: true,
};
const policy: PublicationPolicy = {
  lockBeforeKickoffMinutes: 5,
  maxTaskDelayMinutes: 10,
};
const decide = (over: Partial<Parameters<typeof decidePublication>[0]> = {}) =>
  decidePublication({
    usedScheduleVersionId: 'v2',
    latestScheduleVersionId: 'v2',
    latestSchedule: schedule,
    decisionAt: at(15, 50),
    databaseNow: at(15, 52),
    policy,
    ...over,
  });

describe('decidePublication', () => {
  it('publishes before lockAt on the latest schedule', () => {
    expect(decide()).toEqual({ ok: true, value: { lockAt: at(15, 55) } });
  });

  it('rejects exactly at lockAt and after, even when computed in time', () => {
    expect(decide({ databaseNow: at(15, 55) })).toEqual({
      ok: false,
      error: 'LOCKED',
    });
    expect(decide({ databaseNow: at(15, 55, 0, 1) })).toEqual({
      ok: false,
      error: 'LOCKED',
    });
  });

  it('admits one millisecond before lockAt', () => {
    expect(decide({ databaseNow: at(15, 54, 59, 999) }).ok).toBe(true);
  });

  it('rejects a prediction computed on an obsolete schedule version', () => {
    expect(decide({ usedScheduleVersionId: 'v1' })).toEqual({
      ok: false,
      error: 'STALE_SCHEDULE',
    });
  });

  it('rejects a delayed task beyond the maximum delay', () => {
    expect(
      decide({ decisionAt: at(15, 30), databaseNow: at(15, 40, 0, 1) }),
    ).toEqual({ ok: false, error: 'STALE_TASK' });
    expect(decide({ decisionAt: at(15, 30), databaseNow: at(15, 40) }).ok).toBe(
      true,
    );
  });

  it('rejects a decision instant ahead of the database clock', () => {
    expect(decide({ decisionAt: at(15, 53) })).toEqual({
      ok: false,
      error: 'DECISION_IN_FUTURE',
    });
  });

  it('rejects non-publishable schedules', () => {
    expect(
      decide({ latestSchedule: { ...schedule, isConfirmed: false } }),
    ).toEqual({ ok: false, error: 'NOT_CONFIRMED' });
    expect(
      decide({ latestSchedule: { ...schedule, status: 'POSTPONED' } }),
    ).toEqual({ ok: false, error: 'NOT_SCHEDULED' });
    expect(
      decide({
        latestSchedule: { ...schedule, kickoffPrecision: 'DATE_ONLY' },
      }),
    ).toEqual({ ok: false, error: 'DATE_ONLY_KICKOFF' });
  });
});

describe('checkRestitution (every read)', () => {
  const read = (over: Partial<Parameters<typeof checkRestitution>[0]> = {}) =>
    checkRestitution({
      predictionScheduleVersionId: 'v2',
      predictionLockAt: at(15, 55),
      latestScheduleVersionId: 'v2',
      latestSchedule: schedule,
      now: at(15, 54, 59, 999),
      lockBeforeKickoffMinutes: 5,
      ...over,
    });

  it('restitutes strictly before lockAt', () => {
    expect(read()).toEqual({ ok: true, value: { lockAt: at(15, 55) } });
  });

  it('expires exactly at lockAt and after', () => {
    expect(read({ now: at(15, 55) })).toEqual({ ok: false, error: 'EXPIRED' });
    expect(read({ now: at(17, 0) })).toEqual({ ok: false, error: 'EXPIRED' });
  });

  it('is superseded by a newer schedule version, even before lockAt', () => {
    expect(read({ latestScheduleVersionId: 'v3' })).toEqual({
      ok: false,
      error: 'SUPERSEDED',
    });
  });

  it('is withdrawn when the latest schedule is no longer publishable', () => {
    expect(
      read({ latestSchedule: { ...schedule, status: 'POSTPONED' } }),
    ).toEqual({ ok: false, error: 'WITHDRAWN' });
    expect(
      read({ latestSchedule: { ...schedule, isConfirmed: false } }),
    ).toEqual({ ok: false, error: 'WITHDRAWN' });
  });

  it('never extends the stored lock', () => {
    expect(read({ predictionLockAt: at(15, 50), now: at(15, 51) })).toEqual({
      ok: false,
      error: 'EXPIRED',
    });
  });
});
