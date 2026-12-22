import { err, ok, Result } from '../shared/result';
import { ResultKind } from '../shared/result-kind';

export const ELIGIBILITY_RULE_VERSION = 'eligibility-v1';

export type EligibilityReason =
  | 'REGULAR_RESULT'
  | 'ADMINISTRATIVE_AWARD'
  | 'ABANDONED'
  | 'CANCELLED'
  | 'REPLAYED'
  | 'MANUAL_OVERRIDE';

export type DecisionOrigin = 'RULE' | 'MANUAL';

/** Four independent usages. None implies another. */
export interface EligibilityFlags {
  readonly eligibleForRating: boolean;
  readonly eligibleForGoalModel: boolean;
  readonly eligibleForXgModel: boolean;
  readonly eligibleForEvaluation: boolean;
}

export interface EligibilityDecision extends EligibilityFlags {
  readonly reason: EligibilityReason;
  readonly decidedBy: DecisionOrigin;
  readonly ruleVersion: string;
  readonly note: string | null;
}

const ALL_ELIGIBLE: EligibilityFlags = {
  eligibleForRating: true,
  eligibleForGoalModel: true,
  eligibleForXgModel: true,
  eligibleForEvaluation: true,
};

const NONE_ELIGIBLE: EligibilityFlags = {
  eligibleForRating: false,
  eligibleForGoalModel: false,
  eligibleForXgModel: false,
  eligibleForEvaluation: false,
};

const REASON_BY_KIND: Readonly<Record<ResultKind, EligibilityReason>> = {
  REGULATION_FINAL: 'REGULAR_RESULT',
  ADMINISTRATIVE_AWARD: 'ADMINISTRATIVE_AWARD',
  ABANDONED: 'ABANDONED',
  CANCELLED: 'CANCELLED',
};

/**
 * Default eligibility. Only a regulation-time sporting result is eligible. An administrative
 * award (e.g. a 3-0 awarded), an abandoned or cancelled match, and a match replaced by a replay
 * are excluded from all four usages: they are not a sporting performance. Missing xG never
 * invalidates a final score by itself, so xG eligibility follows the result, not xG presence.
 */
export function deriveEligibility(input: {
  readonly resultKind: ResultKind;
  readonly replacedByReplay: boolean;
}): EligibilityDecision {
  const reason: EligibilityReason = input.replacedByReplay
    ? 'REPLAYED'
    : REASON_BY_KIND[input.resultKind];
  const sporting =
    !input.replacedByReplay && input.resultKind === 'REGULATION_FINAL';
  return {
    ...(sporting ? ALL_ELIGIBLE : NONE_ELIGIBLE),
    reason,
    decidedBy: 'RULE',
    ruleVersion: ELIGIBILITY_RULE_VERSION,
    note: null,
  };
}

export type OverrideError = 'NOTE_REQUIRED';

/**
 * Manual override of individual flags. Flags not mentioned keep their current value. A note is
 * mandatory (mirrors the database CHECK). The result is a new decision, never a mutation.
 */
export function applyManualOverride(
  current: EligibilityDecision,
  changes: Partial<EligibilityFlags>,
  note: string,
): Result<EligibilityDecision, OverrideError> {
  if (note.trim().length === 0) {
    return err('NOTE_REQUIRED');
  }
  return ok({
    eligibleForRating: changes.eligibleForRating ?? current.eligibleForRating,
    eligibleForGoalModel:
      changes.eligibleForGoalModel ?? current.eligibleForGoalModel,
    eligibleForXgModel:
      changes.eligibleForXgModel ?? current.eligibleForXgModel,
    eligibleForEvaluation:
      changes.eligibleForEvaluation ?? current.eligibleForEvaluation,
    reason: 'MANUAL_OVERRIDE',
    decidedBy: 'MANUAL',
    ruleVersion: current.ruleVersion,
    note: note.trim(),
  });
}
