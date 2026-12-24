import { LeagueMatchRecord } from '../../src/domain/model/information-set';
import {
  Instant,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from '../../src/domain/shared/instant';

/** Synthetic leagues and cup for the continental specs (no provider data). */
export const day = (year: number, d: number): Instant =>
  (Date.UTC(year, 7, 1, 19) + d * MS_PER_DAY) as Instant;

export function match(
  matchId: string,
  startYear: number,
  homeTeamId: string,
  awayTeamId: string,
  kickoff: Instant,
  goals: readonly [number, number] | null,
  options: { neutral?: boolean; resultAt?: Instant } = {},
): LeagueMatchRecord {
  const estimated = { availabilityQuality: 'ESTIMATED' as const };
  const collectedAt = day(2030, 0);
  return {
    matchId,
    seasonLabel: `${startYear}-${startYear + 1}`,
    homeTeamId,
    awayTeamId,
    schedule: {
      versionId: `${matchId}-s`,
      scheduledKickoffAt: kickoff,
      kickoffPrecision: 'EXACT_TIME',
      status: 'SCHEDULED',
      isConfirmed: true,
      isNeutralVenue: options.neutral ?? false,
      collectedAt,
      availableAt: (kickoff - 7 * MS_PER_DAY) as Instant,
      ...estimated,
    },
    result: goals && {
      homeGoals: goals[0],
      awayGoals: goals[1],
      collectedAt,
      availableAt:
        options.resultAt ?? ((kickoff + 150 * MS_PER_MINUTE) as Instant),
      ...estimated,
    },
    eligibleForGoalModel: goals !== null,
    eligibleForRating: goals !== null,
    eligibleForEvaluation: goals !== null,
  };
}

/** Double round robin, one round every 5 days; earlier clubs of the list score more. */
export function league(
  code: string,
  startYear: number,
  clubs: readonly string[],
): LeagueMatchRecord[] {
  const out: LeagueMatchRecord[] = [];
  const n = clubs.length;
  for (let round = 0; round < 2 * (n - 1); round += 1) {
    const r = round % (n - 1);
    for (let i = 0; i < n / 2; i += 1) {
      const a = i === 0 ? n - 1 : (r + i) % (n - 1);
      const b = (r + n - 1 - i) % (n - 1);
      const [h, v] = round < n - 1 ? [a, b] : [b, a];
      const id = `${code}-${startYear}-${round}-${i}`;
      const goals = [
        (h < v ? 2 : 1) + ((round + i) % 2),
        v < h ? 2 : (round + i) % 2,
      ] as const;
      out.push(
        match(
          id,
          startYear,
          clubs[h],
          clubs[v],
          day(startYear, 5 * round),
          goals,
        ),
      );
    }
  }
  return out;
}
