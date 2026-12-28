import {
  FixtureAnomaly,
  FixtureObservation,
} from '../../domain/fixtures/fixture-observation';
import { parseInstant } from '../../domain/shared/instant';
import { FINISHED_STATUSES } from './api-client';

/**
 * API-Football v3 /fixtures items -> fixture observations, finished matches only.
 *
 * 90-minute score: `score.fulltime`. Extra time and penalties are delivered apart
 * (`score.extratime`, `score.penalty`), while `goals` includes extra time and is only used as a
 * cross-check of a match finished in 90 minutes.
 */
export const API_FOOTBALL_MAPPER_VERSION = 'apifootball-fixture-mapper-v1';

export interface MappedFixtures {
  readonly season: {
    readonly startYear: number;
    readonly startDate: string;
    readonly endDate: string;
  } | null;
  readonly observations: readonly FixtureObservation[];
  readonly anomalies: readonly FixtureAnomaly[];
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};
const goals = (v: unknown): { home: number; away: number } | null => {
  const { home, away } = obj(v);
  const valid = (g: unknown): g is number =>
    typeof g === 'number' && Number.isInteger(g) && g >= 0;
  return valid(home) && valid(away) ? { home, away } : null;
};
const team = (v: unknown): { externalId: string; name: string } | null => {
  const { id, name } = obj(v);
  return typeof id === 'number' && typeof name === 'string'
    ? { externalId: String(id), name }
    : null;
};

/** Provider id of a finished fixture, or null for anything else. */
export function finishedFixtureId(item: unknown): string | null {
  const { id, status } = obj(obj(item).fixture);
  const code = obj(status).short;
  return typeof id === 'number' &&
    (FINISHED_STATUSES as readonly unknown[]).includes(code)
    ? String(id)
    : null;
}

/** "Regular Season - 12" -> REGULAR_SEASON, "Relegation Round" -> RELEGATION_ROUND. */
const baseStageOf = (round: string): string =>
  round
    .replace(/\s*-\s*\d+$/, '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');

/**
 * League seasons where each pair of clubs meets four times, hence twice at the same home, by
 * "<league>-<season>": number of rounds of the first double round-robin. The second one gets its
 * own stage, since a stage holds one match per home and away pair. Seasons are listed once their
 * number of clubs is checked; elsewhere a repeated pair is reported as DUPLICATE_FIXTURE.
 */
const FIRST_HALF_ROUNDS: Readonly<Record<string, number>> = {
  '419-2023': 18,
  '419-2024': 18,
};

export function stageCodeOf(round: string, leagueSeason: string): string {
  const stage = baseStageOf(round);
  const firstHalf = FIRST_HALF_ROUNDS[leagueSeason];
  const number = Number(/-\s*(\d+)$/.exec(round)?.[1]);
  return stage === 'REGULAR_SEASON' && number > firstHalf
    ? 'REGULAR_SEASON_SECOND_HALF'
    : stage;
}

export function mapFixtures(
  items: readonly unknown[],
  expected: { readonly league: string; readonly season: number },
): MappedFixtures {
  const observations: FixtureObservation[] = [];
  const anomalies: FixtureAnomaly[] = [];
  for (const item of items) {
    const id = finishedFixtureId(item);
    const mapped =
      id === null
        ? { code: 'NOT_FINISHED_DROPPED', detail: '' }
        : toObservation(id, obj(item), expected);
    if ('code' in mapped) anomalies.push({ externalMatchId: id, ...mapped });
    else observations.push(mapped);
  }
  const days = observations
    .map((o) => new Date(o.kickoff.scheduledKickoffAt).toISOString())
    .sort();
  return {
    season:
      days.length === 0
        ? null
        : {
            startYear: expected.season,
            startDate: days[0].slice(0, 10),
            endDate: days[days.length - 1].slice(0, 10),
          },
    observations,
    anomalies,
  };
}

function toObservation(
  externalMatchId: string,
  item: Json,
  expected: { readonly league: string; readonly season: number },
): FixtureObservation | { readonly code: string; readonly detail: string } {
  const fixture = obj(item.fixture);
  const league = obj(item.league);
  const status = String(obj(fixture.status).short);
  if (
    String(league.id) !== expected.league ||
    league.season !== expected.season
  )
    return {
      code: 'INVALID_MATCH',
      detail: `league ${String(league.id)}, season ${String(league.season)}`,
    };
  // Not played to the end: neither a result nor an eligible match.
  if (status === 'ABD') return { code: 'ABANDONED_NOT_IMPORTED', detail: '' };
  const homeTeam = team(obj(item.teams).home);
  const awayTeam = team(obj(item.teams).away);
  if (!homeTeam || !awayTeam || typeof league.round !== 'string')
    return { code: 'INVALID_MATCH', detail: 'teams or round' };
  const kickoff = parseInstant(String(fixture.date));
  if (!kickoff.ok)
    return { code: 'INVALID_KICKOFF', detail: String(fixture.date) };

  const awarded = status === 'AWD' || status === 'WO';
  const regulation = goals(obj(item.score).fulltime);
  const final = goals(item.goals);
  if (!awarded) {
    if (!regulation) return { code: 'NO_REGULATION_SCORE', detail: status };
    if (
      status === 'FT' &&
      (final?.home !== regulation.home || final.away !== regulation.away)
    )
      return { code: 'NO_REGULATION_SCORE', detail: 'goals differ' };
  }
  const score = regulation ?? final;
  return {
    externalMatchId,
    stageCode: stageCodeOf(
      league.round,
      `${expected.league}-${expected.season}`,
    ),
    homeTeam,
    awayTeam,
    kickoff: {
      scheduledKickoffAt: kickoff.value,
      kickoffPrecision: 'EXACT_TIME',
    },
    status: 'SCHEDULED',
    isConfirmed: true,
    result: {
      kind: awarded ? 'ADMINISTRATIVE_AWARD' : 'REGULATION_FINAL',
      homeGoals: score?.home ?? null,
      awayGoals: score?.away ?? null,
      wentBeyondRegulation: status === 'AET' || status === 'PEN',
    },
  };
}
