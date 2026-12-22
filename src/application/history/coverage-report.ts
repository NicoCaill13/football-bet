import {
  classifyCoverage,
  CoverageStatus,
  expectedMatchCount,
  HISTORY_COVERAGE,
} from '../../domain/history/coverage';
import { seasonContaining, SeasonLabel } from '../../domain/history/season';
import { CompetitionCode } from '../../domain/competition/competition-catalog';
import { CivilDate } from '../../domain/shared/instant';
import { HistoryStore } from '../ports/history-store';

export interface SeasonCoverageLine {
  readonly competitionCode: string;
  readonly season: SeasonLabel;
  readonly matches: number;
  readonly expected: number | null;
  readonly status: CoverageStatus;
  readonly matchesWithResult: number;
  readonly matchesWithExactTime: number;
  /** Evaluation target (Time column present) vs ESTIMATED training history. */
  readonly role: 'EVALUATION_TARGET' | 'TRAINING_HISTORY';
  readonly oddsMatches: Readonly<Record<string, number>>;
}

export interface CoverageReport {
  readonly currentSeason: SeasonLabel;
  readonly lines: readonly SeasonCoverageLine[];
  readonly pendingResolutions: Readonly<Record<string, number>>;
  /** Markets the source never provides; reported, never simulated. */
  readonly uncoveredMarkets: readonly string[];
}

/**
 * Coverage of the imported history. The season containing `today` is IN_PROGRESS: its
 * unplayed matches are not counted as missing. Odds coverage is per operator, market and phase.
 */
export async function buildCoverageReport(
  store: HistoryStore,
  today: CivilDate,
): Promise<CoverageReport> {
  const currentSeason = seasonContaining(today);
  const facts = await store.readCoverageFacts();
  const lines = facts
    .map((f): SeasonCoverageLine => {
      const config = HISTORY_COVERAGE[f.competitionCode as CompetitionCode];
      const expected = config
        ? expectedMatchCount(config, f.seasonLabel)
        : null;
      return {
        competitionCode: f.competitionCode,
        season: f.seasonLabel,
        matches: f.matches,
        expected,
        status: classifyCoverage({
          imported: f.matches,
          expected,
          isCurrentSeason: f.seasonLabel === currentSeason,
        }),
        matchesWithResult: f.matchesWithResult,
        matchesWithExactTime: f.matchesWithExactTime,
        role:
          f.matches > 0 && f.matchesWithExactTime === f.matches
            ? 'EVALUATION_TARGET'
            : 'TRAINING_HISTORY',
        oddsMatches: f.oddsMatches,
      };
    })
    .sort(
      (a, b) =>
        a.competitionCode.localeCompare(b.competitionCode) ||
        a.season.localeCompare(b.season),
    );
  return {
    currentSeason,
    lines,
    pendingResolutions: await store.countPendingResolutions(),
    uncoveredMarkets: ['BTTS'],
  };
}
