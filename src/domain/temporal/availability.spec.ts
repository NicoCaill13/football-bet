import { Instant, instantFromEpochMs, toIso } from '../shared/instant';
import {
  checkAvailability,
  estimateResultAvailableAt,
  filterAvailable,
  resolveObservedResultAvailableAt,
  TimedRecord,
} from './availability';
import { checkPublicationAdmissibility } from './lock';

const at = (h: number, m: number, day = 1): Instant =>
  instantFromEpochMs(Date.UTC(2025, 2, day, h, m));

const rec = (
  quality: TimedRecord['availabilityQuality'],
  collectedAt: Instant,
  availableAt: Instant,
): TimedRecord => ({ collectedAt, availableAt, availabilityQuality: quality });

describe('checkAvailability', () => {
  it('PROSPECTIVE admits an OBSERVED record collected and available by T', () => {
    expect(
      checkAvailability(
        rec('OBSERVED', at(9, 0), at(9, 0)),
        at(10, 0),
        'PROSPECTIVE',
      ),
    ).toEqual({ ok: true, value: true });
  });

  it('PROSPECTIVE excludes a record collected after T, even if published earlier', () => {
    expect(
      checkAvailability(
        rec('OBSERVED', at(12, 0), at(8, 0)),
        at(10, 0),
        'PROSPECTIVE',
      ),
    ).toEqual({ ok: false, error: 'COLLECTED_AFTER_DECISION' });
  });

  it('PROSPECTIVE excludes a result whose resultAvailableAt is after T', () => {
    expect(
      checkAvailability(
        rec('OBSERVED', at(9, 0), at(11, 0)),
        at(10, 0),
        'PROSPECTIVE',
      ),
    ).toEqual({ ok: false, error: 'AVAILABLE_AFTER_DECISION' });
  });

  it('PROSPECTIVE never admits PUBLISHED or ESTIMATED data', () => {
    for (const q of ['PUBLISHED', 'ESTIMATED'] as const) {
      expect(
        checkAvailability(rec(q, at(1, 0), at(1, 0)), at(10, 0), 'PROSPECTIVE'),
      ).toEqual({ ok: false, error: 'QUALITY_NOT_ADMITTED' });
    }
  });

  it('is inclusive at T: available exactly at the decision instant', () => {
    expect(
      checkAvailability(
        rec('OBSERVED', at(10, 0), at(10, 0)),
        at(10, 0),
        'PROSPECTIVE',
      ).ok,
    ).toBe(true);
  });

  it('ARCHIVE admits PUBLISHED on its publication instant, not on the import date', () => {
    const published = rec('PUBLISHED', at(23, 0, 20), at(9, 0));
    expect(checkAvailability(published, at(10, 0), 'ARCHIVE').ok).toBe(true);
    expect(checkAvailability(published, at(8, 0), 'ARCHIVE')).toEqual({
      ok: false,
      error: 'AVAILABLE_AFTER_DECISION',
    });
  });

  it('ARCHIVE still refuses ESTIMATED data', () => {
    expect(
      checkAvailability(
        rec('ESTIMATED', at(1, 0), at(1, 0)),
        at(10, 0),
        'ARCHIVE',
      ),
    ).toEqual({ ok: false, error: 'QUALITY_NOT_ADMITTED' });
  });

  it('ESTIMATED_SIMULATION admits ESTIMATED data on its estimated instant', () => {
    const estimated = rec('ESTIMATED', at(23, 0, 20), at(17, 30));
    expect(
      checkAvailability(estimated, at(17, 30), 'ESTIMATED_SIMULATION').ok,
    ).toBe(true);
    expect(
      checkAvailability(estimated, at(17, 29), 'ESTIMATED_SIMULATION').ok,
    ).toBe(false);
  });

  it('an observed future fixture already collected stays admissible', () => {
    // Fixture for a match next week: availableAt is its own collection, not the kickoff.
    expect(
      checkAvailability(
        rec('OBSERVED', at(9, 0), at(9, 0)),
        at(10, 0),
        'PROSPECTIVE',
      ).ok,
    ).toBe(true);
  });
});

describe('15:00 / 16:00 match scenario, decision at 15:55', () => {
  const decisionAt = at(15, 55);
  const kickoff15 = {
    scheduledKickoffAt: at(15, 0),
    kickoffPrecision: 'EXACT_TIME',
  } as const;

  it('the 15:00 result is not available to the 16:00 match: observed late', () => {
    // The final score of the 15:00 match was first collected at 17:40.
    const observed = rec('OBSERVED', at(17, 40), at(17, 40));
    expect(checkAvailability(observed, decisionAt, 'PROSPECTIVE')).toEqual({
      ok: false,
      error: 'COLLECTED_AFTER_DECISION',
    });
  });

  it('the 15:00 result is not available to the 16:00 match: estimated at 17:30', () => {
    const estimate = estimateResultAvailableAt(
      kickoff15,
      'REGULATION_FINAL',
      'SCHEDULED',
    );
    expect(estimate.ok && toIso(estimate.value.availableAt)).toBe(
      '2025-03-01T17:30:00.000Z',
    );
    if (!estimate.ok) throw new Error('unreachable');
    expect(
      checkAvailability(
        { collectedAt: at(20, 0), ...estimate.value },
        decisionAt,
        'ESTIMATED_SIMULATION',
      ).ok,
    ).toBe(false);
  });

  it('kickoff is never proof of availability: kickoff before T does not admit the score', () => {
    // kickoff 15:00 < T 15:55, yet the score is not known.
    const observed = rec('OBSERVED', at(17, 40), at(17, 40));
    expect(kickoff15.scheduledKickoffAt < decisionAt).toBe(true);
    expect(checkAvailability(observed, decisionAt, 'PROSPECTIVE').ok).toBe(
      false,
    );
  });

  it('the 16:00 match itself is locked at 15:55', () => {
    expect(
      checkPublicationAdmissibility(
        {
          scheduledKickoffAt: at(16, 0),
          kickoffPrecision: 'EXACT_TIME',
          status: 'SCHEDULED',
          isConfirmed: true,
        },
        decisionAt,
      ),
    ).toEqual({ ok: false, error: 'LOCKED' });
  });
});

describe('estimateResultAvailableAt', () => {
  it('is kickoff + 150 minutes when the time is known', () => {
    const e = estimateResultAvailableAt(
      { scheduledKickoffAt: at(20, 45), kickoffPrecision: 'EXACT_TIME' },
      'REGULATION_FINAL',
      'SCHEDULED',
    );
    expect(e).toEqual({
      ok: true,
      value: { availableAt: at(23, 15), availabilityQuality: 'ESTIMATED' },
    });
  });

  it('is next day 06:00 UTC when only the date is known', () => {
    const e = estimateResultAvailableAt(
      { scheduledKickoffAt: at(0, 0), kickoffPrecision: 'DATE_ONLY' },
      'REGULATION_FINAL',
      'SCHEDULED',
    );
    expect(e.ok && toIso(e.value.availableAt)).toBe('2025-03-02T06:00:00.000Z');
    expect(e.ok && e.value.availabilityQuality).toBe('ESTIMATED');
  });

  it('crosses month boundaries correctly for a date-only kickoff', () => {
    const e = estimateResultAvailableAt(
      {
        scheduledKickoffAt: instantFromEpochMs(Date.UTC(2025, 1, 28)),
        kickoffPrecision: 'DATE_ONLY',
      },
      'REGULATION_FINAL',
      'SCHEDULED',
    );
    expect(e.ok && toIso(e.value.availableAt)).toBe('2025-03-01T06:00:00.000Z');
  });

  it.each(['ADMINISTRATIVE_AWARD', 'ABANDONED', 'CANCELLED'] as const)(
    'refuses to estimate a %s result',
    (kind) => {
      expect(
        estimateResultAvailableAt(
          { scheduledKickoffAt: at(15, 0), kickoffPrecision: 'EXACT_TIME' },
          kind,
          'SCHEDULED',
        ),
      ).toEqual({ ok: false, error: 'RESULT_NOT_REGULATION' });
    },
  );

  it.each(['POSTPONED', 'SUSPENDED', 'CANCELLED'] as const)(
    'refuses to estimate for a %s schedule',
    (status) => {
      expect(
        estimateResultAvailableAt(
          { scheduledKickoffAt: at(15, 0), kickoffPrecision: 'EXACT_TIME' },
          'REGULATION_FINAL',
          status,
        ),
      ).toEqual({ ok: false, error: 'SCHEDULE_NOT_PLAYED' });
    },
  );
});

describe('resolveObservedResultAvailableAt', () => {
  it('prefers the official availability instant', () => {
    expect(
      resolveObservedResultAvailableAt({
        officialResultAvailableAt: at(17, 20),
        firstCollectedAt: at(18, 0),
      }),
    ).toBe(at(17, 20));
  });

  it('falls back to the first collection of the final result', () => {
    expect(
      resolveObservedResultAvailableAt({
        officialResultAvailableAt: null,
        firstCollectedAt: at(18, 0),
      }),
    ).toBe(at(18, 0));
  });
});

describe('filterAvailable', () => {
  const records = [
    { id: 'a', ...rec('OBSERVED', at(8, 0), at(8, 0)) },
    { id: 'b', ...rec('OBSERVED', at(11, 0), at(11, 0)) },
    { id: 'c', ...rec('ESTIMATED', at(23, 0, 20), at(9, 0)) },
    { id: 'd', ...rec('ESTIMATED', at(23, 0, 20), at(12, 0)) },
  ];

  it('reports admitted records, exclusions with reasons, and the estimated share', () => {
    const out = filterAvailable(records, at(10, 0), 'ESTIMATED_SIMULATION');
    expect(out.available.map((r) => r.id)).toEqual(['a', 'c']);
    expect(out.excluded.map((e) => [e.record.id, e.reason])).toEqual([
      ['b', 'COLLECTED_AFTER_DECISION'],
      ['d', 'AVAILABLE_AFTER_DECISION'],
    ]);
    expect(out.estimatedShare).toBe(0.5);
  });

  it('returns a zero estimated share when nothing is admitted', () => {
    expect(
      filterAvailable(records, at(7, 0), 'PROSPECTIVE').estimatedShare,
    ).toBe(0);
  });

  it('is deterministic and does not mutate its input', () => {
    const snapshot = JSON.stringify(records);
    const first = filterAvailable(records, at(10, 0), 'ESTIMATED_SIMULATION');
    const second = filterAvailable(records, at(10, 0), 'ESTIMATED_SIMULATION');
    expect(second).toEqual(first);
    expect(JSON.stringify(records)).toBe(snapshot);
  });

  it('never admits data from the future in PROSPECTIVE mode', () => {
    const out = filterAvailable(records, at(10, 0), 'PROSPECTIVE');
    expect(out.available.every((r) => r.availableAt <= at(10, 0))).toBe(true);
    expect(
      out.available.every((r) => r.availabilityQuality === 'OBSERVED'),
    ).toBe(true);
  });
});

describe('PRODUCTION mode', () => {
  const T = at(15, 55);

  it('admits any quality collected and available by T', () => {
    for (const q of ['OBSERVED', 'PUBLISHED', 'ESTIMATED'] as const) {
      expect(
        checkAvailability(rec(q, at(9, 0), at(10, 0)), T, 'PRODUCTION'),
      ).toEqual({
        ok: true,
        value: true,
      });
    }
  });

  it('refuses an ESTIMATED or PUBLISHED record collected after T, even if available before', () => {
    for (const q of ['PUBLISHED', 'ESTIMATED'] as const) {
      expect(
        checkAvailability(rec(q, at(16, 0), at(10, 0)), T, 'PRODUCTION'),
      ).toEqual({
        ok: false,
        error: 'COLLECTED_AFTER_DECISION',
      });
    }
  });

  it('refuses a record available after T, even if collected before', () => {
    expect(
      checkAvailability(
        rec('ESTIMATED', at(9, 0), at(17, 30)),
        T,
        'PRODUCTION',
      ),
    ).toEqual({ ok: false, error: 'AVAILABLE_AFTER_DECISION' });
  });

  it('leaves the other modes unchanged for a late collection of estimated data', () => {
    expect(
      checkAvailability(
        rec('ESTIMATED', at(16, 0), at(10, 0)),
        T,
        'ESTIMATED_SIMULATION',
      ).ok,
    ).toBe(true);
  });
});
