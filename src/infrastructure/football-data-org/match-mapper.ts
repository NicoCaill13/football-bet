import {
  FixtureAnomaly,
  FixtureObservation,
} from '../../domain/fixtures/fixture-observation';
import { parseInstant } from '../../domain/shared/instant';
import { ScheduleStatus } from '../../domain/temporal/lock';
import { MatchDto, readMatch, readMatches, readMatchId } from './match-dto';

/**
 * football-data.org v4 /competitions/{code}/matches payload -> fixture observations.
 *
 * 90-minute score (checked on CL 2024/25, 2026-12-22): for duration REGULAR, fullTime is the
 * regulation score; for EXTRA_TIME / PENALTY_SHOOTOUT, fullTime INCLUDES extra time and
 * penalties, and regularTime holds the 90-minute score. A finished non-regular match without
 * regularTime yields no result (anomaly), never fullTime.
 */
export const FOOTBALL_DATA_ORG_MAPPER_VERSION = 'fdorg-match-mapper-v2';

const LIVE_STATUSES = new Set(['LIVE', 'IN_PLAY', 'PAUSED']);

/** National league stage on this provider; mapped to the engine's regular-season stage. */
const PROVIDER_REGULAR_SEASON = 'REGULAR_SEASON';

export interface MappedMatches {
  readonly season: {
    readonly startYear: number;
    readonly startDate: string;
    readonly endDate: string;
  } | null;
  readonly observations: readonly FixtureObservation[];
  readonly anomalies: readonly FixtureAnomaly[];
}

/** Provider statuses kept by the engine. Every other status is an anomaly. */
const SCHEDULE_STATUSES: ReadonlyMap<string, ScheduleStatus> = new Map([
  ['SCHEDULED', 'SCHEDULED'],
  ['TIMED', 'SCHEDULED'],
  ['FINISHED', 'SCHEDULED'],
  ['AWARDED', 'SCHEDULED'],
  ['POSTPONED', 'POSTPONED'],
  ['SUSPENDED', 'SUSPENDED'],
  ['CANCELLED', 'CANCELLED'],
]);

export function mapMatchesPayload(
  payload: unknown,
  regularSeasonStage: string,
): MappedMatches {
  const matches = readMatches(payload);
  if (!matches) {
    return {
      season: null,
      observations: [],
      anomalies: [
        { externalMatchId: null, code: 'INVALID_PAYLOAD', detail: '' },
      ],
    };
  }
  const anomalies: FixtureAnomaly[] = [];
  const observations: FixtureObservation[] = [];
  let season: MappedMatches['season'] = null;
  for (const raw of matches) {
    const id = readMatchId(raw);
    const fail = (code: string, detail = '') =>
      anomalies.push({ externalMatchId: id, code, detail });
    if (id === null) {
      fail('INVALID_MATCH');
      continue;
    }
    const match = readMatch(raw);
    if (LIVE_STATUSES.has(match.status)) {
      // Never stored: the engine has no live data path.
      fail('LIVE_STATUS_DROPPED', match.status);
      continue;
    }
    season ??= match.season && {
      startYear: Number(match.season.startDate.slice(0, 4)),
      ...match.season,
    };
    const observation = toObservation(id, match, regularSeasonStage, fail);
    if (observation) observations.push(observation);
  }
  return { season, observations, anomalies };
}

/** Observation of one match, or null once the reason has been reported. */
function toObservation(
  externalMatchId: string,
  match: MatchDto,
  regularSeasonStage: string,
  fail: (code: string, detail?: string) => void,
): FixtureObservation | null {
  const { status, stage, homeTeam, awayTeam } = match;
  if (!homeTeam || !awayTeam) {
    // Knockout slots without known teams yet.
    fail('TEAMS_NOT_DETERMINED');
    return null;
  }
  const kickoff = parseInstant(match.utcDate);
  if (!kickoff.ok) {
    fail('INVALID_KICKOFF', match.utcDate);
    return null;
  }
  const scheduleStatus = SCHEDULE_STATUSES.get(status);
  if (!scheduleStatus) {
    fail('UNKNOWN_STATUS', status);
    return null;
  }
  const finished = status === 'FINISHED' || status === 'AWARDED';
  const result = finished ? regulationResult(match) : null;
  if (finished && !result) fail('NO_REGULATION_SCORE', match.score.duration);
  return {
    externalMatchId,
    stageCode: stage === PROVIDER_REGULAR_SEASON ? regularSeasonStage : stage,
    homeTeam: { externalId: homeTeam.id, name: homeTeam.name },
    awayTeam: { externalId: awayTeam.id, name: awayTeam.name },
    kickoff: {
      scheduledKickoffAt: kickoff.value,
      kickoffPrecision: 'EXACT_TIME',
    },
    status: scheduleStatus,
    // TIMED = kickoff time confirmed; SCHEDULED = provisional slot, never publishable.
    isConfirmed: status !== 'SCHEDULED',
    result,
  };
}

/** 90-minute score only, see the file header. */
function regulationResult({
  status,
  score,
}: MatchDto): FixtureObservation['result'] {
  const wentBeyondRegulation = score.duration !== 'REGULAR';
  const regulation = wentBeyondRegulation ? score.regularTime : score.fullTime;
  return (
    regulation && {
      kind: status === 'AWARDED' ? 'ADMINISTRATIVE_AWARD' : 'REGULATION_FINAL',
      homeGoals: regulation.home,
      awayGoals: regulation.away,
      wentBeyondRegulation,
    }
  );
}
