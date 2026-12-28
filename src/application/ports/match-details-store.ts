import { Instant } from '../../domain/shared/instant';

export interface MatchDetails {
  readonly externalMatchId: string;
  readonly collectedAt: Instant;
  /** Null when the provider gives no value for one of the teams. */
  readonly expectedGoals: {
    readonly home: number;
    readonly away: number;
  } | null;
  /** Null: not known. A null minute: no red card for that team. */
  readonly dismissals: {
    readonly home: number | null;
    readonly away: number | null;
  } | null;
  /** Why a value above is missing. */
  readonly gaps: readonly string[];
}

export interface DetailsFile {
  readonly name: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly details: MatchDetails;
}

export type DetailsOutcome =
  /** The provider match is not linked to an engine match. */
  | 'MATCH_NOT_LINKED'
  /** Same values already stored, or a more recent collection is. */
  | 'ALREADY_STORED'
  | 'NOTHING_TO_STORE'
  | 'STORED';

export interface MatchDetailsStore {
  /** One transaction for all the files. Rows are only ever added. */
  store(input: {
    readonly providerCode: string;
    readonly toolVersion: string;
    readonly files: readonly DetailsFile[];
  }): Promise<readonly DetailsOutcome[]>;
}
