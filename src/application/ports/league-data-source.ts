import { LeagueMatchRecord } from '../../domain/model/information-set';

/** Everything known about one league's history, with a stable fingerprint of what was read. */
export interface LeagueDataset {
  readonly competitionCode: string;
  readonly records: readonly LeagueMatchRecord[];
  /** Sorted "matchId|scheduleVersionId|resultVersionId|eligibilityVersionId" entries. */
  readonly versionEntries: readonly string[];
  /** Source artifacts behind the records (ids, for the manifest). */
  readonly artifactIds: readonly string[];
  /** Their SHA-256, sorted. */
  readonly artifactSha256: readonly string[];
}

export interface LeagueDataSource {
  /** `seasons` restricts what is read; other seasons are never loaded. Default: all. */
  loadLeague(
    competitionCode: string,
    seasons?: readonly string[],
  ): Promise<LeagueDataset>;
}
