import { applyManualOverride, deriveEligibility } from './eligibility';

const FLAGS = [
  'eligibleForRating',
  'eligibleForGoalModel',
  'eligibleForXgModel',
  'eligibleForEvaluation',
] as const;

describe('deriveEligibility', () => {
  it('makes a regulation sporting result eligible for all four usages', () => {
    const d = deriveEligibility({
      resultKind: 'REGULATION_FINAL',
      replacedByReplay: false,
    });
    expect(FLAGS.map((f) => d[f])).toEqual([true, true, true, true]);
    expect(d.reason).toBe('REGULAR_RESULT');
    expect(d.decidedBy).toBe('RULE');
  });

  it('excludes an administrative award from Elo and goal models by default', () => {
    const d = deriveEligibility({
      resultKind: 'ADMINISTRATIVE_AWARD',
      replacedByReplay: false,
    });
    expect(d.eligibleForRating).toBe(false);
    expect(d.eligibleForGoalModel).toBe(false);
    expect(d.eligibleForXgModel).toBe(false);
    expect(d.eligibleForEvaluation).toBe(false);
    expect(d.reason).toBe('ADMINISTRATIVE_AWARD');
  });

  it.each([
    ['ABANDONED', 'ABANDONED'],
    ['CANCELLED', 'CANCELLED'],
  ] as const)('excludes a %s match everywhere', (resultKind, reason) => {
    const d = deriveEligibility({ resultKind, replacedByReplay: false });
    expect(FLAGS.map((f) => d[f])).toEqual([false, false, false, false]);
    expect(d.reason).toBe(reason);
  });

  it('excludes the original of a replayed match with reason REPLAYED', () => {
    const d = deriveEligibility({
      resultKind: 'REGULATION_FINAL',
      replacedByReplay: true,
    });
    expect(FLAGS.map((f) => d[f])).toEqual([false, false, false, false]);
    expect(d.reason).toBe('REPLAYED');
  });

  it('is deterministic for identical inputs', () => {
    const input = {
      resultKind: 'ADMINISTRATIVE_AWARD',
      replacedByReplay: false,
    } as const;
    expect(deriveEligibility(input)).toEqual(deriveEligibility(input));
  });
});

describe('applyManualOverride', () => {
  const award = deriveEligibility({
    resultKind: 'ADMINISTRATIVE_AWARD',
    replacedByReplay: false,
  });

  it('changes flags independently and keeps the others', () => {
    const r = applyManualOverride(
      award,
      { eligibleForEvaluation: true },
      'Score kept for calibration audit only',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.eligibleForEvaluation).toBe(true);
    expect(r.value.eligibleForRating).toBe(false);
    expect(r.value.eligibleForGoalModel).toBe(false);
    expect(r.value.eligibleForXgModel).toBe(false);
    expect(r.value.reason).toBe('MANUAL_OVERRIDE');
    expect(r.value.decidedBy).toBe('MANUAL');
    expect(r.value.note).toBe('Score kept for calibration audit only');
  });

  it('can switch off a single flag without touching the rest', () => {
    const regular = deriveEligibility({
      resultKind: 'REGULATION_FINAL',
      replacedByReplay: false,
    });
    const r = applyManualOverride(
      regular,
      { eligibleForRating: false },
      'Dead rubber, excluded from Elo',
    );
    expect(r.ok && FLAGS.map((f) => r.value[f])).toEqual([
      false,
      true,
      true,
      true,
    ]);
  });

  it('requires a non-blank note', () => {
    expect(
      applyManualOverride(award, { eligibleForRating: true }, '   '),
    ).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
  });

  it('does not mutate the previous decision', () => {
    const before = JSON.stringify(award);
    applyManualOverride(award, { eligibleForRating: true }, 'note');
    expect(JSON.stringify(award)).toBe(before);
  });
});
