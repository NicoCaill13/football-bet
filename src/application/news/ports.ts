import { Deposit } from '../../domain/news/deposit';
import { ExpiryRule } from '../../domain/news/expiry';
import { LinkOutcome } from '../../domain/news/match-link';
import {
  IssuerMatch,
  NewsCategory,
  NewsStatus,
} from '../../domain/news/news-fact';
import { RecordedFact } from '../../domain/news/news-state';
import { TeamId } from '../../domain/shared/ids';
import { Instant } from '../../domain/shared/instant';
import { KickoffPrecision } from '../../domain/temporal/lock';

/** Content-addressed bytes outside the database and outside Git. */
export interface NewsTextStore {
  digest(bytes: Uint8Array): string;
  /** Null when absent. */
  read(sha256: string): Promise<Uint8Array | null>;
  /** Returns false when the same content was already there. */
  put(sha256: string, bytes: Uint8Array): Promise<boolean>;
  /** Returns false when there was nothing to delete. */
  delete(sha256: string): Promise<boolean>;
  /** Digests of stored texts, and names of files that are not one. */
  list(): Promise<{
    readonly digests: readonly string[];
    readonly foreign: readonly string[];
  }>;
}

/** Byte range in the stored file, with the digest of these bytes. Never the quote itself. */
export interface Evidence {
  readonly start: number;
  readonly end: number;
  readonly sha256: string;
}

export interface NewEvent {
  readonly playerName: string;
  readonly category: NewsCategory;
  readonly status: NewsStatus;
  readonly evidence: Evidence;
  readonly linkOutcome: LinkOutcome;
  readonly match: IssuerMatch | null;
  readonly expiresAt: Instant;
  readonly expiryRule: ExpiryRule;
  readonly expiryQuality: 'PUBLISHED' | 'ESTIMATED';
}

export type ExtractionStatus = 'COMPLETED' | 'UNSUPPORTED_LANGUAGE';
export type RemovalScope = 'TEXT_ONLY' | 'TEXT_AND_FACTS';
export const REMOVAL_REASONS = ['RIGHTS', 'PRIVACY', 'MISTAKE'] as const;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];

export interface IssuerContext {
  /** Normalized names of the issuer. */
  readonly names: readonly string[];
  readonly matches: readonly IssuerMatch[];
}

export interface StoredFact extends RecordedFact {
  readonly teamName: string;
  readonly kickoff: {
    readonly scheduledKickoffAt: Instant;
    readonly kickoffPrecision: KickoffPrecision;
  } | null;
}

/** Writes the news tables only. Reads teams and fixtures, never changes them. */
export interface NewsStore {
  databaseNow(): Promise<Instant>;
  /** Candidates only: one name contains the other, on whole words. Never a resolution. */
  teamsNamed(
    name: string,
  ): Promise<readonly { readonly id: string; readonly name: string }[]>;
  issuerContext(teamId: TeamId, after: Instant): Promise<IssuerContext | null>;
  findDeposit(
    sha256: string,
    teamId: TeamId,
    sourceUrl: string,
  ): Promise<Deposit | null>;
  saveDeposit(input: {
    readonly sha256: string;
    readonly byteSize: number;
    readonly deposit: Deposit;
    readonly extractorVersion: string;
    readonly status: ExtractionStatus;
    readonly events: readonly NewEvent[];
  }): Promise<void>;
  /** Source URL of every deposit of this content. */
  depositUrls(sha256: string): Promise<readonly string[]>;
  /** Removal scopes already recorded for this content. */
  removalScopes(sha256: string): Promise<readonly RemovalScope[]>;
  /** Records the removal and, with TEXT_AND_FACTS, deletes every row of this content. */
  recordRemoval(
    sha256: string,
    scope: RemovalScope,
    reason: RemovalReason,
  ): Promise<void>;
  removedDigests(): Promise<readonly string[]>;
  /** Evidence per deposited content. */
  evidenceByDigest(): Promise<ReadonlyMap<string, readonly Evidence[]>>;
  facts(): Promise<readonly StoredFact[]>;
}
