import { CivilDate } from '../shared/instant';
import { err, ok, Result } from '../shared/result';

/** Canonical season label, e.g. "2019-2020". */
export type SeasonLabel = string;

/** First month (inclusive) in which a European club season may start. */
const SEASON_START_FIRST_MONTH = 7;

export function seasonLabelFromStartYear(startYear: number): SeasonLabel {
  return `${startYear}-${startYear + 1}`;
}

export function seasonStartYear(label: SeasonLabel): number {
  const m = /^(\d{4})-(\d{4})$/.exec(label);
  if (!m || Number(m[2]) !== Number(m[1]) + 1) {
    throw new RangeError(`Invalid season label: ${label}`);
  }
  return Number(m[1]);
}

export type SeasonInferenceError =
  | 'NO_MATCH_DATE'
  | 'EARLIEST_MATCH_OUTSIDE_SEASON_START_WINDOW'
  | 'DIRECTORY_SEASON_MISMATCH';

/**
 * Infers the season of a single-season file from its earliest match date: a season always starts
 * between July and December. A late finish (e.g. July or August 2020 for 2019-2020) never decides
 * the season, so the latest dates are deliberately ignored.
 */
export function inferSeasonFromDates(
  dates: readonly CivilDate[],
): Result<SeasonLabel, SeasonInferenceError> {
  if (dates.length === 0) {
    return err('NO_MATCH_DATE');
  }
  const earliest = [...dates].sort(
    (a, b) => a.year - b.year || a.month - b.month || a.day - b.day,
  )[0];
  if (earliest.month < SEASON_START_FIRST_MONTH) {
    return err('EARLIEST_MATCH_OUTSIDE_SEASON_START_WINDOW');
  }
  return ok(seasonLabelFromStartYear(earliest.year));
}

/** Provider directory convention "1920" for 2019-2020; null when the name does not follow it. */
export function seasonFromDirectoryName(name: string): SeasonLabel | null {
  const m = /^(\d{2})(\d{2})$/.exec(name);
  if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) {
    return null;
  }
  return seasonLabelFromStartYear(2000 + Number(m[1]));
}

/** Season inferred from dates, cross-checked against the directory name when it is meaningful. */
export function resolveFileSeason(
  dates: readonly CivilDate[],
  directoryName: string | null,
): Result<SeasonLabel, SeasonInferenceError> {
  const inferred = inferSeasonFromDates(dates);
  if (!inferred.ok) {
    return inferred;
  }
  const fromDirectory =
    directoryName === null ? null : seasonFromDirectoryName(directoryName);
  if (fromDirectory !== null && fromDirectory !== inferred.value) {
    return err('DIRECTORY_SEASON_MISMATCH');
  }
  return inferred;
}

/** Season label containing a civil date (July to June). */
export function seasonContaining(date: CivilDate): SeasonLabel {
  return seasonLabelFromStartYear(
    date.month >= SEASON_START_FIRST_MONTH ? date.year : date.year - 1,
  );
}
