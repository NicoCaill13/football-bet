import { InternalEntityId, MappingId, ProviderId } from '../shared/ids';
import { Instant } from '../shared/instant';

export type EntityType = 'TEAM' | 'COMPETITION' | 'SEASON' | 'MATCH';

/** Exact link between a provider identifier and an internal identity, valid over a period. */
export interface ProviderMapping {
  readonly id: MappingId;
  readonly providerId: ProviderId;
  readonly entityType: EntityType;
  /** Provider identifier as delivered (numeric id, or exact name for CSV sources). */
  readonly externalId: string;
  readonly internalId: InternalEntityId;
  readonly validFrom: Instant;
  /** Exclusive end; null means open-ended. */
  readonly validTo: Instant | null;
}

/** Name-based hint. Proposes candidates only, never resolves an identity. */
export interface AliasEntry {
  readonly entityType: EntityType;
  readonly internalId: InternalEntityId;
  readonly normalizedAlias: string;
}

export interface IdentityObservation {
  readonly providerId: ProviderId;
  readonly entityType: EntityType;
  readonly externalId: string;
  readonly observedName: string;
  /** Context of the observation, e.g. { competition: 'L1', season: '2024-2025' }. */
  readonly scope: Readonly<Record<string, string>>;
  /** Instant at which the mapping validity is evaluated (e.g. the match date). */
  readonly at: Instant;
}

export interface ResolutionQueueEntry {
  readonly providerId: ProviderId;
  readonly entityType: EntityType;
  readonly externalId: string;
  readonly scopeKey: string;
  readonly observedName: string;
  /** Proposed internal ids from exact normalized alias equality; sorted, never applied. */
  readonly candidates: readonly InternalEntityId[];
}

export type IdentityResolution =
  | {
      readonly status: 'RESOLVED';
      readonly mappingId: MappingId;
      readonly internalId: InternalEntityId;
    }
  | { readonly status: 'QUEUED'; readonly entry: ResolutionQueueEntry };

/**
 * Lowercase, accent-insensitive, punctuation and whitespace-insensitive form of a name. This is
 * a normalization for exact comparison, not a similarity measure: "Paris SG" and
 * "Paris Saint-Germain" stay different.
 */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Deterministic context key: "k=v;k=v" sorted by key. Never empty-nullable (unique-key safe). */
export function buildScopeKey(scope: Readonly<Record<string, string>>): string {
  return Object.keys(scope)
    .sort()
    .map((key) => `${key}=${scope[key]}`)
    .join(';');
}

function isValidAt(mapping: ProviderMapping, at: Instant): boolean {
  return (
    mapping.validFrom <= at &&
    (mapping.validTo === null || at < mapping.validTo)
  );
}

/**
 * Resolves a provider identity. Only an exact mapping (provider, type, external id) valid at
 * `at` resolves it. Anything else (unknown, expired, ambiguous) is queued with alias-based
 * candidates for human resolution. A single alias candidate is still only a candidate: no
 * silent or fuzzy join. Callers must SKIP a prediction whose identity is required and queued.
 */
export function resolveIdentity(
  observation: IdentityObservation,
  mappings: readonly ProviderMapping[],
  aliases: readonly AliasEntry[],
): IdentityResolution {
  const exact = mappings.filter(
    (m) =>
      m.providerId === observation.providerId &&
      m.entityType === observation.entityType &&
      m.externalId === observation.externalId &&
      isValidAt(m, observation.at),
  );
  if (exact.length === 1) {
    return {
      status: 'RESOLVED',
      mappingId: exact[0].id,
      internalId: exact[0].internalId,
    };
  }
  const wanted = normalizeName(observation.observedName);
  const candidates = [
    ...new Set(
      aliases
        .filter(
          (a) =>
            a.entityType === observation.entityType &&
            a.normalizedAlias === wanted,
        )
        .map((a) => a.internalId),
    ),
  ].sort();
  return {
    status: 'QUEUED',
    entry: {
      providerId: observation.providerId,
      entityType: observation.entityType,
      externalId: observation.externalId,
      scopeKey: buildScopeKey(observation.scope),
      observedName: observation.observedName,
      candidates,
    },
  };
}
