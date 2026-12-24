import { normalizeName } from '../identity/identity-resolution';
import { TeamId } from '../shared/ids';
import { Instant } from '../shared/instant';
import { computeLockAt, KickoffPrecision } from '../temporal/lock';
import { NewsStatus } from './news-fact';

export interface RecordedFact {
  readonly teamId: TeamId;
  readonly playerName: string;
  readonly status: NewsStatus;
  readonly publishedAt: Instant;
  /** Database clock at insertion: the only proof that the fact was known. */
  readonly recordedAt: Instant;
  readonly expiresAt: Instant;
}

export interface PlayerState {
  readonly teamId: TeamId;
  readonly playerName: string;
  /** UNKNOWN once expired: the end of an absence never proves availability. */
  readonly status: NewsStatus | 'CONTRADICTORY' | 'UNKNOWN';
  readonly until: Instant | null;
  /** Facts agreeing with the latest status since it last changed (repeats included). */
  readonly confirmations: number;
}

/**
 * State known at T, derived from immutable rows. The latest published status governs, even after
 * it expires: an older fact never comes back to life. Different statuses published at the same
 * instant are contradictory.
 */
export function newsStateAt(
  facts: readonly RecordedFact[],
  at: Instant,
): PlayerState[] {
  const groups = new Map<string, RecordedFact[]>();
  for (const f of facts) {
    if (f.recordedAt > at || f.publishedAt > at) continue;
    const key = `${f.teamId}|${normalizeName(f.playerName)}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, group]) => {
      const sorted = [...group].sort((a, b) => b.publishedAt - a.publishedAt);
      const latest = sorted[0];
      const base = { teamId: latest.teamId, playerName: latest.playerName };
      const simultaneous = sorted.filter(
        (f) => f.publishedAt === latest.publishedAt,
      );
      if (simultaneous.some((f) => f.status !== latest.status)) {
        const until = Math.max(...simultaneous.map((f) => f.expiresAt));
        return until > at
          ? {
              ...base,
              status: 'CONTRADICTORY',
              until: until as Instant,
              confirmations: 0,
            }
          : { ...base, status: 'UNKNOWN', until: null, confirmations: 0 };
      }
      const change = sorted.findIndex((f) => f.status !== latest.status);
      const run = change === -1 ? sorted : sorted.slice(0, change);
      const until = Math.max(...run.map((f) => f.expiresAt)) as Instant;
      return until > at
        ? { ...base, status: latest.status, until, confirmations: run.length }
        : {
            ...base,
            status: 'UNKNOWN',
            until: null,
            confirmations: run.length,
          };
    });
}

/** Usable in a prospective evaluation of the match only if recorded strictly before its lock. */
export function recordedBeforeLock(
  recordedAt: Instant,
  kickoff: {
    readonly scheduledKickoffAt: Instant;
    readonly kickoffPrecision: KickoffPrecision;
  },
): boolean {
  const lock = computeLockAt(kickoff);
  return lock.ok && recordedAt < lock.value;
}
