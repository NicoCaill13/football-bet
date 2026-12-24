import {
  MarketCode,
  OperatorCode,
  PricePhase,
} from '../../domain/history/history-row';
import { SeasonLabel } from '../../domain/history/season';
import {
  Prices,
  ResultFacts,
  ScheduleFacts,
} from '../../domain/history/versioning';
import { EligibilityDecision } from '../../domain/eligibility/eligibility';
import {
  ArtifactId,
  CompetitionId,
  MatchId,
  ProviderId,
  SeasonId,
  TeamId,
} from '../../domain/shared/ids';
import { CivilDate, Instant } from '../../domain/shared/instant';
import { TimestampQuality } from '../../domain/temporal/availability';
import { IdentityStore } from './identity-store';

export type CollectionId = string & { readonly __collection: true };

export interface ReferenceSeed {
  readonly provider: { readonly code: string; readonly name: string };
  readonly competitions: readonly {
    readonly code: string;
    readonly name: string;
    readonly kind: 'DOMESTIC_LEAGUE' | 'CONTINENTAL_CLUB';
  }[];
  readonly operators: readonly {
    readonly code: OperatorCode;
    readonly name: string;
    readonly kind: 'BOOKMAKER' | 'PROVIDER_AGGREGATE';
  }[];
  /** Provider competition code -> internal competition code. */
  readonly competitionMappings: Readonly<Record<string, string>>;
}

export const snapshotKey = (
  operator: OperatorCode,
  market: MarketCode,
  phase: PricePhase,
): string => `${operator}|${market}|${phase}`;

export interface StoredMatchState {
  readonly matchId: MatchId;
  readonly latestSchedule: {
    readonly version: number;
    readonly facts: ScheduleFacts;
  } | null;
  readonly latestResult: {
    readonly version: number;
    readonly facts: ResultFacts;
  } | null;
  readonly latestEligibility: {
    readonly version: number;
    readonly decidedBy: 'RULE' | 'MANUAL';
  } | null;
  /** Artifacts that already produced a schedule / result version for this match. */
  readonly scheduleArtifacts: ReadonlySet<string>;
  readonly resultArtifacts: ReadonlySet<string>;
  /** Latest prices per snapshotKey, and snapshot keys already written per artifact. */
  readonly latestPrices: ReadonlyMap<string, Prices>;
  readonly snapshotArtifactKeys: ReadonlySet<string>;
}

/** Key of a fixture inside a season: home and away internal team ids. */
export const fixtureKey = (home: TeamId, away: TeamId): string =>
  `${home}|${away}`;

/** All writes of one source file run in one unit of work (one database transaction). */
export interface UpcomingSchedule {
  readonly matchId: MatchId;
  readonly homeTeam: string;
  readonly awayTeam: string;
  readonly facts: ScheduleFacts;
}

export interface HistoryUnitOfWork extends IdentityStore {
  recordArtifact(input: {
    readonly providerId: ProviderId;
    readonly collectionId: CollectionId;
    readonly sha256: string;
    readonly byteSize: number;
    readonly mediaType: string;
    readonly originalName: string;
    readonly collectedAt: Instant;
  }): Promise<{ readonly artifactId: ArtifactId; readonly isNew: boolean }>;
  competitionCode(competitionId: CompetitionId): Promise<string>;
  ensureSeason(input: {
    readonly competitionId: CompetitionId;
    readonly label: SeasonLabel;
    readonly startsOn: CivilDate;
    readonly endsOn: CivilDate;
  }): Promise<SeasonId>;
  ensureAffiliation(teamId: TeamId, seasonId: SeasonId): Promise<void>;
  /** Keyed by fixtureKey. Only regular-season fixtures (stageCode) of the season. */
  loadSeasonState(
    seasonId: SeasonId,
    stageCode: string,
  ): Promise<ReadonlyMap<string, StoredMatchState>>;
  /** Latest schedule of every match of the season, all stages, kicking off after an instant. */
  upcomingSchedules(
    seasonId: SeasonId,
    after: Instant,
  ): Promise<readonly UpcomingSchedule[]>;
  createMatch(input: {
    readonly seasonId: SeasonId;
    readonly stageCode: string;
    readonly homeTeamId: TeamId;
    readonly awayTeamId: TeamId;
  }): Promise<MatchId>;
  /**
   * Exact provider match id -> engine match link (idempotent). Returns the match currently
   * linked to that provider id; a different one than `matchId` is a conflict for the caller.
   */
  linkMatch(input: {
    readonly providerId: ProviderId;
    readonly externalId: string;
    readonly matchId: MatchId;
  }): Promise<MatchId>;
  insertScheduleVersion(input: {
    readonly matchId: MatchId;
    readonly version: number;
    readonly facts: ScheduleFacts;
    readonly availableAt: Instant;
    readonly availabilityQuality: TimestampQuality;
    readonly sourceArtifactId: ArtifactId;
  }): Promise<void>;
  insertResultVersion(input: {
    readonly matchId: MatchId;
    readonly version: number;
    readonly facts: ResultFacts;
    readonly resultAvailableAt: Instant;
    readonly resultAvailabilityQuality: TimestampQuality;
    readonly sourceArtifactId: ArtifactId;
  }): Promise<string>;
  insertEligibilityVersion(input: {
    readonly matchId: MatchId;
    readonly version: number;
    readonly resultVersionId: string;
    readonly decision: EligibilityDecision;
  }): Promise<void>;
  insertSnapshot(input: {
    readonly matchId: MatchId;
    readonly operator: OperatorCode;
    readonly market: MarketCode;
    readonly phase: PricePhase;
    readonly sourceArtifactId: ArtifactId;
    readonly prices: Prices;
  }): Promise<void>;
}

export interface CoverageFacts {
  readonly competitionCode: string;
  readonly seasonLabel: SeasonLabel;
  readonly matches: number;
  readonly matchesWithResult: number;
  readonly matchesWithExactTime: number;
  /** Distinct matches with at least one snapshot, per snapshotKey. */
  readonly oddsMatches: Readonly<Record<string, number>>;
}

export interface HistoryStore {
  seedReference(seed: ReferenceSeed): Promise<ProviderId>;
  openCollection(input: {
    readonly providerId: ProviderId;
    readonly toolVersion: string;
    readonly startedAt: Instant;
    /** Defaults to LOCAL_FILE_IMPORT. */
    readonly kind?: 'LOCAL_FILE_IMPORT' | 'API_SYNC';
  }): Promise<CollectionId>;
  closeCollection(
    collectionId: CollectionId,
    status: 'COMPLETED' | 'FAILED',
    completedAt: Instant,
  ): Promise<void>;
  inTransaction<T>(work: (uow: HistoryUnitOfWork) => Promise<T>): Promise<T>;
  readCoverageFacts(): Promise<readonly CoverageFacts[]>;
  countPendingResolutions(): Promise<Readonly<Record<string, number>>>;
}
