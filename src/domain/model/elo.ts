import { seasonStartYear } from '../history/season';
import { Instant } from '../shared/instant';
import { CalibrationPair, Outcome1x2 } from './ordered-logit';

/**
 * Elo 1X2 ratings (spec 9.2), one rating pool per league.
 *   E_H = 1 / (1 + 10^((R_A - R_H - HFA) / 400)),  R'_H = R_H + K (S_H - E_H), opposite for away.
 * HFA is used in the update only. Between seasons a rating is pulled towards the initial rating
 * by the regression fraction (applied lazily, once per elapsed season). Results are applied in
 * the order of their availability instant, never by kickoff, so a result is used only from the
 * moment it is available (15:00 kickoff, result at 17:30: not in a 15:50 decision).
 */
export const ELO_VERSION = 'elo-1x2-v1';

export interface EloConfig {
  readonly initialRating: number;
  readonly k: number;
  readonly homeAdvantage: number;
  readonly seasonRegression: number;
}

export interface EloEvent {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
  /** Instant from which the result may be used (mode-specific effective availability). */
  readonly availableAt: Instant;
  /** Orders results that became available together, such as one sync after several days. */
  readonly kickoffAt: Instant;
  /**
   * Temporal bootstrap: number of copies of the event (its week drawn k times, default 1). The
   * update is applied k times in a row, as if the result appeared k times in the stream; events
   * of multiplicity 0 are left out by the caller.
   */
  readonly copies?: number;
}

interface TeamRating {
  rating: number;
  seasonStart: number;
}

export function outcomeOf(homeGoals: number, awayGoals: number): Outcome1x2 {
  return homeGoals > awayGoals
    ? 'HOME'
    : homeGoals === awayGoals
      ? 'DRAW'
      : 'AWAY';
}

/** Events in application order: (availableAt, kickoffAt, matchId). */
export function sortEloEvents(events: readonly EloEvent[]): EloEvent[] {
  return [...events].sort(
    (a, b) =>
      a.availableAt - b.availableAt ||
      a.kickoffAt - b.kickoffAt ||
      (a.matchId < b.matchId ? -1 : 1),
  );
}

export interface EloCalibrationPair extends CalibrationPair {
  readonly availableAt: Instant;
  readonly seasonLabel: string;
}

/**
 * Incremental Elo over a sorted event list. advanceTo(T) applies every event with
 * availableAt <= T; T must be non-decreasing. A fresh runner replaying to the same T yields the
 * same ratings (checkpoint == full recomputation).
 */
export class EloRunner {
  private readonly ratings = new Map<string, TeamRating>();
  private cursor = 0;
  private last = -Infinity;
  /** Pre-update rating differences (without HFA) and outcomes, in application order. */
  readonly pairs: EloCalibrationPair[] = [];

  constructor(
    private readonly config: EloConfig,
    private readonly events: readonly EloEvent[],
  ) {}

  advanceTo(decisionAt: Instant): void {
    if (decisionAt < this.last) {
      throw new RangeError(
        'EloRunner.advanceTo requires a non-decreasing instant.',
      );
    }
    this.last = decisionAt;
    while (
      this.cursor < this.events.length &&
      this.events[this.cursor].availableAt <= decisionAt
    ) {
      this.apply(this.events[this.cursor]);
      this.cursor += 1;
    }
  }

  /** Number of applied events (a pure function of the decision instant). */
  get appliedCount(): number {
    return this.cursor;
  }

  /** Rating of a team as seen for a match of the given season (regressed if a season passed). */
  ratingFor(teamId: string, seasonLabel: string): number {
    const season = seasonStartYear(seasonLabel);
    const t = this.ratings.get(teamId);
    if (!t) return this.config.initialRating;
    const gap = season - t.seasonStart;
    if (gap <= 0) return t.rating;
    const keep = (1 - this.config.seasonRegression) ** gap;
    return (
      this.config.initialRating + (t.rating - this.config.initialRating) * keep
    );
  }

  snapshot(): ReadonlyMap<string, { rating: number; seasonStart: number }> {
    return new Map([...this.ratings].map(([k, v]) => [k, { ...v }]));
  }

  private apply(e: EloEvent): void {
    const copies = e.copies ?? 1;
    if (!(Number.isInteger(copies) && copies >= 1)) {
      throw new RangeError('EloEvent.copies must be a positive integer.');
    }
    for (let c = 0; c < copies; c += 1) this.applyOnce(e);
  }

  private applyOnce(e: EloEvent): void {
    const season = seasonStartYear(e.seasonLabel);
    const rh = this.ratingFor(e.homeTeamId, e.seasonLabel);
    const ra = this.ratingFor(e.awayTeamId, e.seasonLabel);
    const expectedHome =
      1 / (1 + 10 ** ((ra - rh - this.config.homeAdvantage) / 400));
    const outcome = outcomeOf(e.homeGoals, e.awayGoals);
    const scoreHome = outcome === 'HOME' ? 1 : outcome === 'DRAW' ? 0.5 : 0;
    const delta = this.config.k * (scoreHome - expectedHome);
    this.pairs.push({
      ratingDiff: rh - ra,
      outcome,
      availableAt: e.availableAt,
      seasonLabel: e.seasonLabel,
    });
    this.ratings.set(e.homeTeamId, { rating: rh + delta, seasonStart: season });
    this.ratings.set(e.awayTeamId, { rating: ra - delta, seasonStart: season });
  }
}
