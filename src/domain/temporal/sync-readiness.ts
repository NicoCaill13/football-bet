import { seasonContaining, seasonStartYear } from '../history/season';
import { Instant, MS_PER_MINUTE } from '../shared/instant';
import { err, ok, Result } from '../shared/result';

/** A daily run with a margin: beyond this age the calendar is considered stale. */
export const MAX_SYNC_AGE_HOURS = 26;

export interface SyncedTarget {
  readonly providerCompetitionCode: string;
  readonly seasonStartYear: number;
}

export interface LatestSync {
  readonly status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  readonly completedAt: Instant | null;
  /** Targets whose response was stored by this collection. */
  readonly targets: readonly SyncedTarget[];
}

export interface SyncNotReady {
  readonly reason:
    | 'NO_SYNC'
    | 'SYNC_NOT_COMPLETED'
    | 'SYNC_IN_FUTURE'
    | 'SYNC_TOO_OLD'
    | 'SYNC_INCOMPLETE_COVERAGE';
  readonly detail: string;
}

/** Start year of the July-to-June season containing an instant (UTC). */
export function currentSeasonStartYear(at: Instant): number {
  const d = new Date(at);
  return seasonStartYear(
    seasonContaining({
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
    }),
  );
}

/**
 * Whether predictions may be published on the stored calendars. Only the latest sync counts:
 * an older complete one never makes up for a failed, running, stale or partial one.
 */
export function checkSyncReadiness(input: {
  readonly latest: LatestSync | null;
  readonly databaseNow: Instant;
  readonly requiredCompetitionCodes: readonly string[];
}): Result<true, SyncNotReady> {
  const { latest, databaseNow } = input;
  if (latest === null) return err({ reason: 'NO_SYNC', detail: 'none found' });
  if (latest.status !== 'COMPLETED' || latest.completedAt === null) {
    return err({ reason: 'SYNC_NOT_COMPLETED', detail: latest.status });
  }
  const completed = new Date(latest.completedAt).toISOString();
  if (latest.completedAt > databaseNow) {
    return err({ reason: 'SYNC_IN_FUTURE', detail: `completed ${completed}` });
  }
  if (
    databaseNow - latest.completedAt >
    MAX_SYNC_AGE_HOURS * 60 * MS_PER_MINUTE
  ) {
    return err({ reason: 'SYNC_TOO_OLD', detail: `completed ${completed}` });
  }
  const season = currentSeasonStartYear(databaseNow);
  const synced = new Set(
    latest.targets
      .filter((t) => t.seasonStartYear === season)
      .map((t) => t.providerCompetitionCode),
  );
  const missing = input.requiredCompetitionCodes.filter((c) => !synced.has(c));
  if (missing.length > 0) {
    return err({
      reason: 'SYNC_INCOMPLETE_COVERAGE',
      detail: `missing for season ${season}: ${missing.join(', ')}`,
    });
  }
  return ok(true);
}
