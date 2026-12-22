/**
 * Typed internal identifiers (UUID strings). Internal ids are stable and independent of any
 * provider identifier; provider ids only appear as raw externalId strings in identity mapping.
 */
declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TeamId = Brand<string, 'TeamId'>;
export type CompetitionId = Brand<string, 'CompetitionId'>;
export type SeasonId = Brand<string, 'SeasonId'>;
export type MatchId = Brand<string, 'MatchId'>;
export type ProviderId = Brand<string, 'ProviderId'>;
export type ArtifactId = Brand<string, 'ArtifactId'>;
export type MappingId = Brand<string, 'MappingId'>;

/** Internal id of any identity-resolvable entity. */
export type InternalEntityId = TeamId | CompetitionId | SeasonId | MatchId;
