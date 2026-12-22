import { CompetitionCode } from '../competition/competition-catalog';
import { SeasonLabel, seasonStartYear } from './season';

/**
 * Expected number of matches per season, as configuration data (no competition-specific code).
 * Counts are the full regular-season fixture count; exceptions record truncated seasons.
 */
export interface SeasonCountRule {
  /** First season (inclusive) for which this count applies. */
  readonly from: SeasonLabel;
  readonly matches: number;
}

export interface CompetitionCoverageConfig {
  readonly rules: readonly SeasonCountRule[];
  readonly exceptions: Readonly<Record<SeasonLabel, number>>;
}

export const HISTORY_FIRST_SEASON: SeasonLabel = '2014-2015';

export const HISTORY_COVERAGE: Readonly<
  Partial<Record<CompetitionCode, CompetitionCoverageConfig>>
> = Object.freeze({
  L1: {
    rules: [
      { from: '2014-2015', matches: 380 },
      { from: '2023-2024', matches: 306 },
    ],
    // Season stopped in March 2020 (COVID-19), never resumed.
    exceptions: { '2019-2020': 279 },
  },
  LL: { rules: [{ from: '2014-2015', matches: 380 }], exceptions: {} },
  PL: { rules: [{ from: '2014-2015', matches: 380 }], exceptions: {} },
  SA: { rules: [{ from: '2014-2015', matches: 380 }], exceptions: {} },
  BUN: { rules: [{ from: '2014-2015', matches: 306 }], exceptions: {} },
});

export function expectedMatchCount(
  config: CompetitionCoverageConfig,
  season: SeasonLabel,
): number | null {
  const exception = config.exceptions[season];
  if (exception !== undefined) {
    return exception;
  }
  const year = seasonStartYear(season);
  const applicable = config.rules
    .filter((r) => seasonStartYear(r.from) <= year)
    .sort((a, b) => seasonStartYear(b.from) - seasonStartYear(a.from));
  return applicable.length === 0 ? null : applicable[0].matches;
}

export type CoverageStatus =
  | 'COMPLETE'
  | 'PARTIAL'
  | 'IN_PROGRESS'
  | 'EXCEEDS_EXPECTED'
  | 'NO_EXPECTATION';

/**
 * The current season is IN_PROGRESS: unplayed matches are not missing. A past season below its
 * expected count is PARTIAL; above it is EXCEEDS_EXPECTED (to investigate, never trimmed).
 */
export function classifyCoverage(input: {
  readonly imported: number;
  readonly expected: number | null;
  readonly isCurrentSeason: boolean;
}): CoverageStatus {
  if (input.expected === null) {
    return 'NO_EXPECTATION';
  }
  if (input.imported > input.expected) {
    return 'EXCEEDS_EXPECTED';
  }
  if (input.isCurrentSeason) {
    return 'IN_PROGRESS';
  }
  return input.imported === input.expected ? 'COMPLETE' : 'PARTIAL';
}
