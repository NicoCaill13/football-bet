import { SeasonLabel } from '../../domain/history/season';
import { Instant } from '../../domain/shared/instant';

/** A fixture played, without any score. */
export interface PlayedFixture {
  readonly externalId: string;
  readonly kickoffAt: Instant;
  readonly teamExternalIds: readonly [string, string];
}

export interface CalendarFile {
  readonly providerCompetitionId: string;
  readonly seasonLabel: SeasonLabel;
  readonly requestPath: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly fixtures: readonly PlayedFixture[];
}

export type CalendarOutcome =
  | {
      readonly ok: true;
      readonly followedTeams: number;
      readonly entriesAdded: number;
    }
  /** Clubs without a provider link: names, or null when the league season itself is absent. */
  | { readonly ok: false; readonly unlinkedClubs: readonly string[] | null };

export interface CalendarStore {
  /**
   * One transaction: every fixture of the linked clubs, then the proof that the calendar was read
   * in full. Nothing is written while a club of `leagues` has no provider link.
   */
  store(input: {
    readonly providerCode: string;
    readonly toolVersion: string;
    readonly leagues: readonly string[];
    readonly collectedAt: Instant;
    readonly completeBefore: Instant;
    readonly file: CalendarFile;
  }): Promise<CalendarOutcome>;
}
