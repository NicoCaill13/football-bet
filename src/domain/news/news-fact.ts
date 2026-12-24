import { MatchId } from '../shared/ids';
import { Instant } from '../shared/instant';
import { KickoffPrecision } from '../temporal/lock';

/**
 * News are archived for observation only. The literal types make any other value a compile error;
 * nothing outside the news modules reads this policy (test/architecture/news-isolation.spec.ts).
 */
export const NEWS_POLICY: {
  readonly observationOnly: true;
  readonly weight: 0;
} = Object.freeze({ observationOnly: true, weight: 0 });

export type NewsCategory = 'INJURY' | 'SUSPENSION' | 'UNSPECIFIED';
export type NewsStatus = 'OUT' | 'DOUBTFUL' | 'AVAILABLE';

/** Stated end of an absence, as written in the sentence. */
export type StatedEnd =
  | { readonly kind: 'DATE'; readonly at: Instant }
  | { readonly kind: 'DURATION'; readonly at: Instant };

/** Half-open range of UTF-16 indices in the decoded text. */
export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface ExtractedFact {
  /** Name as written. Players are never resolved to an identity. */
  readonly playerName: string;
  readonly category: NewsCategory;
  readonly status: NewsStatus;
  readonly evidence: TextRange;
  readonly statedEnd: StatedEnd | null;
}

/** A scheduled match of the issuing club, seen from that club. */
export interface IssuerMatch {
  readonly matchId: MatchId;
  readonly scheduleVersionId: string;
  readonly kickoffAt: Instant;
  readonly kickoffPrecision: KickoffPrecision;
  /** Normalized names of the opponent. */
  readonly opponentNames: readonly string[];
}
