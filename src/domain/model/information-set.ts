import { Instant, MS_PER_DAY, MS_PER_MINUTE } from '../shared/instant';
import {
  AvailabilityMode,
  checkAvailability,
  requiresCollection,
  TimestampQuality,
} from '../temporal/availability';
import {
  checkPublicationAdmissibility,
  KickoffPrecision,
  PublicationRejection,
  ScheduleStatus,
} from '../temporal/lock';
import { FitMatch, FitProblem } from './poisson-fit';

/** Decision horizons, minutes before kickoff. H-10min is the primary horizon. */
export const BACKTEST_HORIZONS = [
  { code: 'H-24h', minutes: 1440 },
  { code: 'H-60min', minutes: 60 },
  { code: 'H-10min', minutes: 10 },
] as const;
export type HorizonCode = (typeof BACKTEST_HORIZONS)[number]['code'];
interface Timed {
  readonly collectedAt: Instant;
  readonly availableAt: Instant;
  readonly availabilityQuality: TimestampQuality;
}

/** One league match as read at its latest versions; provider independent. */
export interface LeagueMatchRecord {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly schedule: Timed & {
    readonly versionId: string;
    readonly scheduledKickoffAt: Instant;
    readonly kickoffPrecision: KickoffPrecision;
    readonly status: ScheduleStatus;
    readonly isConfirmed: boolean;
    readonly isNeutralVenue: boolean;
  };
  /** Regulation-time result, or null when not played. */
  readonly result:
    (Timed & { readonly homeGoals: number; readonly awayGoals: number }) | null;
  readonly eligibleForGoalModel: boolean;
  readonly eligibleForRating: boolean;
  readonly eligibleForEvaluation: boolean;
}

/**
 * Instant from which a record passes checkAvailability in the given mode, or null when its
 * quality is never admitted. Admission at T is then exactly "effective <= T", which makes the
 * admitted set a prefix of the records sorted by this instant.
 */
export function effectiveInstant(
  t: Timed,
  mode: AvailabilityMode,
): Instant | null {
  const probe = checkAvailability(t, t.availableAt, mode);
  if (!probe.ok && probe.error === 'QUALITY_NOT_ADMITTED') return null;
  return requiresCollection(t.availabilityQuality, mode)
    ? (Math.max(t.collectedAt, t.availableAt) as Instant)
    : t.availableAt;
}

/** What the system held at T: anything collected later is removed before any reconstruction. */
export function collectedBy(
  records: readonly LeagueMatchRecord[],
  at: Instant,
): LeagueMatchRecord[] {
  return records
    .filter((r) => r.schedule.collectedAt <= at)
    .map((r) =>
      r.result && r.result.collectedAt > at ? { ...r, result: null } : r,
    );
}

interface Entry {
  readonly at: Instant;
  readonly record: LeagueMatchRecord;
}

export interface LeagueTimeline {
  readonly mode: AvailabilityMode;
  /** Goal-model-eligible results, sorted by (effective instant, matchId). */
  readonly results: readonly Entry[];
  /** Schedules, sorted by (effective instant, matchId). */
  readonly schedules: readonly Entry[];
}

const byInstantThenId = (a: Entry, b: Entry): number =>
  a.at - b.at || (a.record.matchId < b.record.matchId ? -1 : 1);

export function buildLeagueTimeline(
  records: readonly LeagueMatchRecord[],
  mode: AvailabilityMode,
): LeagueTimeline {
  const results: Entry[] = [];
  const schedules: Entry[] = [];
  for (const record of records) {
    const s = effectiveInstant(record.schedule, mode);
    if (s !== null) schedules.push({ at: s, record });
    if (record.result && record.eligibleForGoalModel) {
      const r = effectiveInstant(record.result, mode);
      if (r !== null) results.push({ at: r, record });
    }
  }
  return {
    mode,
    results: results.sort(byInstantThenId),
    schedules: schedules.sort(byInstantThenId),
  };
}

/** Number of entries admitted at T (entries with at <= T). */
function prefixLength(entries: readonly Entry[], decisionAt: Instant): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (entries[mid].at <= decisionAt) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface InformationSet {
  /**
   * Exact identity of the fit inputs: the admitted results and the team set. Two decisions with
   * the same key produce the same fit, so the fit may be shared (no approximation).
   */
  readonly key: string;
  readonly build: () => {
    readonly teamIds: readonly string[];
    readonly problem: FitProblem;
    /** Admitted training records, aligned with problem.matches. */
    readonly admitted: readonly LeagueMatchRecord[];
    /** Schedules of any season known at T (league membership, e.g. promoted teams). */
    readonly knownSchedules: readonly LeagueMatchRecord[];
    /** Teams of the target-season schedules known at T: the division of that season. */
    readonly seasonTeamIds: readonly string[];
  };
}

/**
 * Training information at decision instant T for a target match. Weights are
 * exp(-xi * (t_last - t_m) / day), anchored on the latest admitted match: the normalized
 * objective is invariant to a common weight factor, so this equals anchoring on T exactly
 * while keeping the fit a function of the admitted set only.
 * Team set: teams of admitted results and of target-season schedules known at T (which include
 * the target), sorted by id. The target's own result is never admitted before its kickoff.
 */
export function informationAt(
  timeline: LeagueTimeline,
  target: LeagueMatchRecord,
  decisionAt: Instant,
  config: { readonly xiPerDay: number; readonly nu: number },
): InformationSet {
  const nSchedules = prefixLength(timeline.schedules, decisionAt);
  const targetKnown = timeline.schedules
    .slice(0, nSchedules)
    .some((e) => e.record.matchId === target.matchId);
  if (!targetKnown) {
    // The target teams must belong to the schedule prefix, so the key below stays exact.
    throw new Error(
      'Target schedule is not available at the decision instant.',
    );
  }
  return leagueInformationAt(timeline, target.seasonLabel, decisionAt, config);
}

/** Same information set without a target of this league (e.g. a club seen in a cup). */
export function leagueInformationAt(
  timeline: LeagueTimeline,
  seasonLabel: string,
  decisionAt: Instant,
  config: { readonly xiPerDay: number; readonly nu: number },
): InformationSet {
  const nResults = prefixLength(timeline.results, decisionAt);
  const nSchedules = prefixLength(timeline.schedules, decisionAt);
  const key = [timeline.mode, seasonLabel, nResults, nSchedules].join('|');
  const build = () => {
    const admitted = timeline.results.slice(0, nResults).map((e) => e.record);
    const teams = new Set<string>();
    for (const r of admitted) {
      teams.add(r.homeTeamId);
      teams.add(r.awayTeamId);
    }
    const seasonTeams = new Set<string>();
    for (const e of timeline.schedules.slice(0, nSchedules)) {
      if (e.record.seasonLabel === seasonLabel) {
        seasonTeams.add(e.record.homeTeamId);
        seasonTeams.add(e.record.awayTeamId);
      }
    }
    for (const id of seasonTeams) teams.add(id);
    const teamIds = [...teams].sort();
    const index = new Map(teamIds.map((id, i) => [id, i]));
    const latest = admitted.reduce(
      (m, r) => Math.max(m, r.schedule.scheduledKickoffAt),
      -Infinity,
    );
    const matches: FitMatch[] = admitted.map((r) => {
      const result = r.result;
      if (!result) throw new Error('Admitted record without result.');
      const ageDays = (latest - r.schedule.scheduledKickoffAt) / MS_PER_DAY;
      return {
        home: index.get(r.homeTeamId) as number,
        away: index.get(r.awayTeamId) as number,
        homeGoals: result.homeGoals,
        awayGoals: result.awayGoals,
        weight: Math.exp(-config.xiPerDay * ageDays),
      };
    });
    return {
      teamIds,
      problem: { teamCount: teamIds.length, matches, nu: config.nu },
      admitted,
      knownSchedules: timeline.schedules
        .slice(0, nSchedules)
        .map((e) => e.record),
      seasonTeamIds: [...seasonTeams].sort(),
    };
  };
  return { key, build };
}

export type TargetRejection =
  | 'NO_RESULT'
  | 'NOT_ELIGIBLE_FOR_EVALUATION'
  | 'SCHEDULE_NOT_AVAILABLE'
  | PublicationRejection;

/**
 * Decision instant for a target at a horizon, with the pre-match lock enforced in the domain:
 * the schedule must be known at T (in the timeline's mode) and T < lockAt (strict).
 */
export function decisionFor(
  target: LeagueMatchRecord,
  horizonMinutes: number,
  mode: AvailabilityMode,
):
  | {
      readonly ok: true;
      readonly decisionAt: Instant;
      readonly lockAt: Instant;
    }
  | { readonly ok: false; readonly reason: TargetRejection } {
  if (!target.result) return { ok: false, reason: 'NO_RESULT' };
  if (!target.eligibleForEvaluation) {
    return { ok: false, reason: 'NOT_ELIGIBLE_FOR_EVALUATION' };
  }
  const decisionAt = (target.schedule.scheduledKickoffAt -
    horizonMinutes * MS_PER_MINUTE) as Instant;
  const admissible = checkPublicationAdmissibility(target.schedule, decisionAt);
  if (!admissible.ok) return { ok: false, reason: admissible.error };
  if (!checkAvailability(target.schedule, decisionAt, mode).ok) {
    return { ok: false, reason: 'SCHEDULE_NOT_AVAILABLE' };
  }
  return { ok: true, decisionAt, lockAt: admissible.value.lockAt };
}

export type UpcomingRejection =
  'OUTSIDE_WINDOW' | 'SCHEDULE_NOT_AVAILABLE' | PublicationRejection;

/**
 * Production target at decision instant T: kickoff in (T, windowEndAt], schedule known at T in
 * the given mode, and the pre-match lock enforced in the domain (confirmed, scheduled, exact
 * time, T < lockAt strictly). No result is required: the match has not been played.
 */
export function upcomingDecision(
  target: LeagueMatchRecord,
  decisionAt: Instant,
  windowEndAt: Instant,
  mode: AvailabilityMode,
):
  | { readonly ok: true; readonly lockAt: Instant }
  | { readonly ok: false; readonly reason: UpcomingRejection } {
  const kickoff = target.schedule.scheduledKickoffAt;
  if (!(decisionAt < kickoff && kickoff <= windowEndAt)) {
    return { ok: false, reason: 'OUTSIDE_WINDOW' };
  }
  const admissible = checkPublicationAdmissibility(target.schedule, decisionAt);
  if (!admissible.ok) return { ok: false, reason: admissible.error };
  if (!checkAvailability(target.schedule, decisionAt, mode).ok) {
    return { ok: false, reason: 'SCHEDULE_NOT_AVAILABLE' };
  }
  return { ok: true, lockAt: admissible.value.lockAt };
}

/** Deterministic processing order of targets. */
export function byKickoff(a: LeagueMatchRecord, b: LeagueMatchRecord): number {
  return (
    a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
    (a.matchId < b.matchId ? -1 : 1)
  );
}
