import { deriveEligibility } from '../../domain/eligibility/eligibility';
import {
  estimateScheduleAvailableAt,
  nextVersion,
  resultChanged,
  ResultFacts,
  scheduleChanged,
  ScheduleFacts,
} from '../../domain/history/versioning';
import { ArtifactId, SeasonId, TeamId } from '../../domain/shared/ids';
import { Instant } from '../../domain/shared/instant';
import {
  estimateResultAvailableAt,
  TimestampQuality,
} from '../../domain/temporal/availability';
import {
  fixtureKey,
  HistoryUnitOfWork,
  StoredMatchState,
} from '../ports/history-store';

/** What one source says about one match, whatever its format. */
export interface MatchFacts {
  readonly schedule: ScheduleFacts;
  readonly result: {
    readonly facts: ResultFacts;
    /** Extra time or penalties: the end of the match cannot be estimated from the kickoff. */
    readonly wentBeyondRegulation: boolean;
  } | null;
}

export interface MatchRecording {
  readonly match: StoredMatchState;
  readonly facts: MatchFacts;
  readonly artifactId: ArtifactId;
  readonly collectedAt: Instant;
  /** Past season rebuilt after the fact: the availability of first versions is estimated. */
  readonly reconstructed: boolean;
}

export interface MatchRecordingOutcome {
  readonly scheduleWritten: boolean;
  readonly kickoffChanged: boolean;
  /** Quality of the result version written, null when none was. */
  readonly resultWritten: TimestampQuality | null;
  readonly resultCorrected: boolean;
  readonly eligibilityWritten: boolean;
  readonly notes: readonly { readonly code: string; readonly detail: string }[];
}

interface Availability {
  readonly at: Instant;
  readonly quality: TimestampQuality;
}

/** Match of a fixture in the loaded season state, created (and added to the state) when absent. */
export async function findOrCreateMatch(
  uow: HistoryUnitOfWork,
  state: Map<string, StoredMatchState>,
  fixture: {
    readonly seasonId: SeasonId;
    readonly stageCode: string;
    readonly homeTeamId: TeamId;
    readonly awayTeamId: TeamId;
  },
): Promise<{ readonly match: StoredMatchState; readonly created: boolean }> {
  const key = fixtureKey(fixture.homeTeamId, fixture.awayTeamId);
  const known = state.get(key);
  if (known) return { match: known, created: false };
  const match: StoredMatchState = {
    matchId: await uow.createMatch(fixture),
    latestSchedule: null,
    latestResult: null,
    latestEligibility: null,
    scheduleArtifacts: new Set(),
    resultArtifacts: new Set(),
    latestPrices: new Map(),
    snapshotArtifactKeys: new Set(),
  };
  state.set(key, match);
  return { match, created: true };
}

/**
 * Appends the schedule, result and eligibility versions of one match, only for changed facts and
 * once per artifact. Only the FIRST version of a reconstructed match has an estimated
 * availability: a later version is a correction, known from its collection and never before.
 */
export async function recordMatchFacts(
  uow: HistoryUnitOfWork,
  input: MatchRecording,
): Promise<MatchRecordingOutcome> {
  const schedule = await recordSchedule(uow, input);
  const result = await recordResult(uow, input);
  return { ...schedule, ...result };
}

async function recordSchedule(
  uow: HistoryUnitOfWork,
  { match, facts, artifactId, collectedAt, reconstructed }: MatchRecording,
): Promise<Pick<MatchRecordingOutcome, 'scheduleWritten' | 'kickoffChanged'>> {
  const { schedule } = facts;
  const previous = match.latestSchedule?.facts ?? null;
  if (
    match.scheduleArtifacts.has(artifactId) ||
    !scheduleChanged(previous, schedule)
  ) {
    return { scheduleWritten: false, kickoffChanged: false };
  }
  const estimated = reconstructed && previous === null;
  await uow.insertScheduleVersion({
    matchId: match.matchId,
    version: nextVersion(match.latestSchedule?.version ?? null),
    facts: schedule,
    availableAt: estimated
      ? estimateScheduleAvailableAt(schedule.scheduledKickoffAt)
      : collectedAt,
    availabilityQuality: estimated ? 'ESTIMATED' : 'OBSERVED',
    sourceArtifactId: artifactId,
  });
  return {
    scheduleWritten: true,
    kickoffChanged:
      previous?.kickoffPrecision === 'EXACT_TIME' &&
      previous.scheduledKickoffAt !== schedule.scheduledKickoffAt,
  };
}

async function recordResult(
  uow: HistoryUnitOfWork,
  input: MatchRecording,
): Promise<
  Pick<
    MatchRecordingOutcome,
    'resultWritten' | 'resultCorrected' | 'eligibilityWritten' | 'notes'
  >
> {
  const { match, artifactId } = input;
  const facts = input.facts.result?.facts;
  const previous = match.latestResult?.facts ?? null;
  if (
    !facts ||
    match.resultArtifacts.has(artifactId) ||
    !resultChanged(previous, facts)
  ) {
    return {
      resultWritten: null,
      resultCorrected: false,
      eligibilityWritten: false,
      notes: [],
    };
  }
  const notes: { code: string; detail: string }[] = [];
  if (previous) {
    notes.push({
      code: 'RESULT_DIFFERS_FROM_STORED',
      detail: `${previous.homeGoals}-${previous.awayGoals} -> ${facts.homeGoals}-${facts.awayGoals}`,
    });
  }
  const availability = resultAvailability(input);
  const resultVersionId = await uow.insertResultVersion({
    matchId: match.matchId,
    version: nextVersion(match.latestResult?.version ?? null),
    facts,
    resultAvailableAt: availability.at,
    resultAvailabilityQuality: availability.quality,
    sourceArtifactId: artifactId,
  });
  const manual = match.latestEligibility?.decidedBy === 'MANUAL';
  if (manual) {
    notes.push({
      code: 'MANUAL_ELIGIBILITY_KEPT',
      detail: 'Result changed; manual eligibility decision left untouched.',
    });
  } else {
    await uow.insertEligibilityVersion({
      matchId: match.matchId,
      version: nextVersion(match.latestEligibility?.version ?? null),
      resultVersionId,
      decision: deriveEligibility({
        resultKind: facts.kind,
        replacedByReplay: false,
      }),
    });
  }
  return {
    resultWritten: availability.quality,
    resultCorrected: previous !== null,
    eligibilityWritten: !manual,
    notes,
  };
}

/** Kickoff + 150 min for a reconstructed 90-minute match (spec 2); collection otherwise. */
function resultAvailability(input: MatchRecording): Availability {
  const { schedule, result } = input.facts;
  if (
    input.reconstructed &&
    input.match.latestResult === null &&
    result &&
    !result.wentBeyondRegulation
  ) {
    const estimate = estimateResultAvailableAt(
      schedule,
      result.facts.kind,
      schedule.status,
    );
    if (estimate.ok) {
      return {
        at: estimate.value.availableAt,
        quality: estimate.value.availabilityQuality,
      };
    }
  }
  return { at: input.collectedAt, quality: 'OBSERVED' };
}
