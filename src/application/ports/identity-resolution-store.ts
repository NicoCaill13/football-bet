import { ProviderId, TeamId } from '../../domain/shared/ids';
import { Instant } from '../../domain/shared/instant';

export interface PendingTeamEntry {
  readonly queueId: string;
  readonly externalId: string;
  readonly observedName: string;
  readonly scopeKey: string;
  readonly candidates: readonly string[];
}

/**
 * Manual identity resolution. Every write records an explicit decision: a mapping with origin
 * MANUAL_RESOLUTION and a note, an alias for future candidate proposals, and the resolved queue
 * entries. Nothing here matches names approximately.
 */
export interface IdentityResolutionStore {
  providerIdByCode(code: string): Promise<ProviderId>;
  listPendingTeams(
    providerId: ProviderId,
  ): Promise<readonly PendingTeamEntry[]>;
  teamExists(teamId: TeamId): Promise<boolean>;
  /** Maps every pending entry of (provider, TEAM, externalId) to the team, atomically. */
  mapExternalIdToTeam(input: {
    readonly providerId: ProviderId;
    readonly externalId: string;
    /** Name stored as alias (defaults to externalId, which is the name for CSV sources). */
    readonly aliasName?: string;
    readonly teamId: TeamId;
    readonly note: string;
    readonly resolvedAt: Instant;
  }): Promise<number>;
  /** Creates the team, then maps it as above, in one transaction. */
  createTeamForExternalId(input: {
    readonly providerId: ProviderId;
    readonly externalId: string;
    readonly teamName: string;
    readonly note: string;
    readonly resolvedAt: Instant;
  }): Promise<{ readonly teamId: TeamId; readonly resolvedEntries: number }>;
  reject(input: {
    readonly queueId: string;
    readonly note: string;
    readonly resolvedAt: Instant;
  }): Promise<void>;
}
