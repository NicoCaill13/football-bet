import { NEWS_POLICY } from '../../domain/news/news-fact';
import {
  newsStateAt,
  PlayerState,
  recordedBeforeLock,
} from '../../domain/news/news-state';
import { Instant } from '../../domain/shared/instant';
import { NewsStore } from './ports';

export interface NewsReport {
  readonly at: Instant;
  readonly policy: typeof NEWS_POLICY;
  readonly players: readonly (PlayerState & { readonly teamName: string })[];
  /** Facts attached to a match, by whether they were recorded strictly before its lock. */
  readonly linkedFacts: {
    readonly beforeLock: number;
    readonly tooLate: number;
  };
}

/** What was known at T (default: now). Reads the archive only. */
export async function reportNews(
  store: NewsStore,
  requestedAt?: Instant,
): Promise<NewsReport> {
  const now = await store.databaseNow();
  const at = requestedAt ?? now;
  if (at > now) throw new Error('--at is in the future.');
  const facts = await store.facts();
  const teamNames = new Map(facts.map((f) => [f.teamId, f.teamName]));
  const linked = facts.flatMap((f) =>
    f.kickoff && f.recordedAt <= at
      ? [recordedBeforeLock(f.recordedAt, f.kickoff)]
      : [],
  );
  const beforeLock = linked.filter(Boolean).length;
  return {
    at,
    policy: NEWS_POLICY,
    players: newsStateAt(facts, at).map((p) => ({
      ...p,
      teamName: teamNames.get(p.teamId) ?? p.teamId,
    })),
    linkedFacts: { beforeLock, tooLate: linked.length - beforeLock },
  };
}
