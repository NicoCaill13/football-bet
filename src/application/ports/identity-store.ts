import {
  AliasEntry,
  EntityType,
  ProviderMapping,
  ResolutionQueueEntry,
} from '../../domain/identity/identity-resolution';
import { ProviderId } from '../../domain/shared/ids';

/** Persistence needed by identity resolution. Reads return candidates; only the domain decides. */
export interface IdentityStore {
  findMappings(
    providerId: ProviderId,
    entityType: EntityType,
    externalId: string,
  ): Promise<readonly ProviderMapping[]>;
  findAliasesByNormalizedName(
    entityType: EntityType,
    normalizedName: string,
  ): Promise<readonly AliasEntry[]>;
  /** Idempotent on (providerId, entityType, externalId, scopeKey). */
  enqueueResolution(entry: ResolutionQueueEntry): Promise<void>;
}
