import { Instant } from '../shared/instant';
import {
  checkSyncReadiness,
  currentSeasonStartYear,
  LatestSync,
} from './sync-readiness';

const at = (iso: string) => Date.parse(iso) as Instant;
const NOW = at('2027-01-11T18:00:00Z');
const HOUR = 3_600_000;
const complete: LatestSync = {
  status: 'COMPLETED',
  completedAt: (NOW - HOUR) as Instant,
  targets: ['FL1', 'CL'].map((providerCompetitionCode) => ({
    providerCompetitionCode,
    seasonStartYear: 2026,
  })),
};
const check = (latest: LatestSync | null) => {
  const r = checkSyncReadiness({
    latest,
    databaseNow: NOW,
    requiredCompetitionCodes: ['FL1', 'CL'],
  });
  return r.ok ? 'READY' : r.error.reason;
};

describe('checkSyncReadiness', () => {
  it('accepts a complete and recent sync', () => {
    expect(check(complete)).toBe('READY');
  });

  it('refuses when there is no sync, or when it is not COMPLETED', () => {
    expect(check(null)).toBe('NO_SYNC');
    for (const status of ['RUNNING', 'FAILED'] as const) {
      expect(check({ ...complete, status })).toBe('SYNC_NOT_COMPLETED');
    }
    expect(check({ ...complete, completedAt: null })).toBe(
      'SYNC_NOT_COMPLETED',
    );
  });

  it('accepts exactly 26 hours and refuses one millisecond more', () => {
    const limit = (NOW - 26 * HOUR) as Instant;
    expect(check({ ...complete, completedAt: limit })).toBe('READY');
    expect(check({ ...complete, completedAt: (limit - 1) as Instant })).toBe(
      'SYNC_TOO_OLD',
    );
  });

  it('refuses a completion later than the database clock', () => {
    expect(check({ ...complete, completedAt: NOW })).toBe('READY');
    expect(check({ ...complete, completedAt: (NOW + 1) as Instant })).toBe(
      'SYNC_IN_FUTURE',
    );
  });

  it('refuses a missing competition or another season', () => {
    const [fl1, cl] = complete.targets;
    expect(check({ ...complete, targets: [fl1] })).toBe(
      'SYNC_INCOMPLETE_COVERAGE',
    );
    expect(
      check({ ...complete, targets: [fl1, { ...cl, seasonStartYear: 2025 }] }),
    ).toBe('SYNC_INCOMPLETE_COVERAGE');
  });

  it('switches season on 1 July UTC', () => {
    expect(currentSeasonStartYear(at('2027-06-30T23:59:59Z'))).toBe(2026);
    expect(currentSeasonStartYear(at('2027-07-01T00:00:00Z'))).toBe(2027);
  });
});
