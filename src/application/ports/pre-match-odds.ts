import { Instant } from '../../domain/shared/instant';
import { ScheduleForPublication } from '../../domain/temporal/lock';
import { MarketCode } from './market-data-source';

/** A fixture announced as not started by the provider. */
export interface AnnouncedFixture {
  readonly externalId: string;
  readonly competitionCode: string;
  readonly kickoffAt: Instant;
  readonly homeExternalId: string;
  readonly awayExternalId: string;
}

/** Complete market of one bookmaker, prices as normalized decimal strings. */
export interface OddsQuote {
  readonly operator: string;
  readonly market: MarketCode;
  readonly prices: Readonly<Record<string, string>>;
}

export interface OddsReading {
  readonly requestPath: string;
  readonly sha256: string;
  readonly byteSize: number;
  /** Null when the provider has no odds for the fixture. */
  readonly odds: {
    /** Update instant of the whole fixture at the provider, never the quote time of a bookmaker. */
    readonly sourceUpdatedAt: Instant;
    readonly quotes: readonly OddsQuote[];
    /** Markets absent or incomplete, e.g. "PINNACLE BTTS". Never filled from another bookmaker. */
    readonly missing: readonly string[];
  } | null;
}

export interface PreMatchOddsSource {
  notStarted(utcDate: string): Promise<readonly AnnouncedFixture[]>;
  /** The answer is complete once `received` is called, before anything is read from it. */
  odds(
    fixtureExternalId: string,
    received: () => Promise<Instant>,
  ): Promise<{
    readonly collectedAt: Instant;
    readonly read: () => OddsReading;
  }>;
}

export interface OddsTarget {
  readonly matchId: string;
  readonly label: string;
  readonly competitionCode: string;
  /** Null without a provider link. */
  readonly homeExternalId: string | null;
  readonly awayExternalId: string | null;
  readonly schedule: ScheduleForPublication;
}

export interface PreMatchOddsStore {
  /** Matches of the competitions whose latest kickoff is in [from, to), by kickoff. */
  targets(input: {
    readonly providerCode: string;
    readonly competitionCodes: readonly string[];
    readonly from: Instant;
    readonly to: Instant;
  }): Promise<readonly OddsTarget[]>;
  /**
   * One transaction, after a new lock check on the latest schedule with the database clock.
   * LOCKED: nothing is written. UNCHANGED: same answer as an earlier reading, only the new
   * reading is recorded.
   */
  store(input: {
    readonly providerCode: string;
    readonly toolVersion: string;
    readonly matchId: string;
    readonly collectedAt: Instant;
    readonly reading: OddsReading;
  }): Promise<'STORED' | 'UNCHANGED' | 'LOCKED'>;
}
