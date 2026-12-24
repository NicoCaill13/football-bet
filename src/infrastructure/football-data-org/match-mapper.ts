import {
  FixtureAnomaly,
  FixtureObservation,
} from '../../domain/fixtures/fixture-observation';
import { parseInstant } from '../../domain/shared/instant';
import { ScheduleStatus } from '../../domain/temporal/lock';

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

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isGoal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

function scorePair(v: unknown): { home: number; away: number } | null {
  if (!isObj(v) || !isGoal(v.home) || !isGoal(v.away)) return null;
  return { home: v.home, away: v.away };
}

export function mapMatchesPayload(
  payload: unknown,
  regularSeasonStage: string,
): MappedMatches {
  const anomalies: FixtureAnomaly[] = [];
  const observations: FixtureObservation[] = [];
  if (!isObj(payload) || !Array.isArray(payload.matches)) {
    return {
      season: null,
      observations,
      anomalies: [
        { externalMatchId: null, code: 'INVALID_PAYLOAD', detail: '' },
      ],
    };
  }
  let season: MappedMatches['season'] = null;
  for (const raw of payload.matches) {
    const id = isObj(raw) && raw.id !== undefined ? String(raw.id) : null;
    const fail = (code: string, detail = '') =>
      anomalies.push({ externalMatchId: id, code, detail });
    if (!isObj(raw) || id === null) {
      fail('INVALID_MATCH');
      continue;
    }
    const status = String(raw.status);
    if (LIVE_STATUSES.has(status)) {
      // Never stored: the engine has no live data path.
      fail('LIVE_STATUS_DROPPED', status);
      continue;
    }
    const s = raw.season;
    if (
      season === null &&
      isObj(s) &&
      typeof s.startDate === 'string' &&
      typeof s.endDate === 'string'
    ) {
      season = {
        startYear: Number(s.startDate.slice(0, 4)),
        startDate: s.startDate,
        endDate: s.endDate,
      };
    }
    const home = raw.homeTeam;
    const away = raw.awayTeam;
    if (
      !isObj(home) ||
      !isObj(away) ||
      home.id === null ||
      home.id === undefined ||
      away.id === null ||
      away.id === undefined ||
      typeof home.name !== 'string' ||
      typeof away.name !== 'string'
    ) {
      // Knockout slots without known teams yet.
      fail('TEAMS_NOT_DETERMINED');
      continue;
    }
    const kickoff =
      typeof raw.utcDate === 'string' ? parseInstant(raw.utcDate) : null;
    if (!kickoff || !kickoff.ok) {
      fail('INVALID_KICKOFF', String(raw.utcDate));
      continue;
    }
    let scheduleStatus: ScheduleStatus;
    let result: FixtureObservation['result'] = null;
    if (['SCHEDULED', 'TIMED', 'FINISHED', 'AWARDED'].includes(status)) {
      scheduleStatus = 'SCHEDULED';
    } else if (status === 'POSTPONED') {
      scheduleStatus = 'POSTPONED';
    } else if (status === 'SUSPENDED') {
      scheduleStatus = 'SUSPENDED';
    } else if (status === 'CANCELLED') {
      scheduleStatus = 'CANCELLED';
    } else {
      fail('UNKNOWN_STATUS', status);
      continue;
    }
    if (status === 'FINISHED' || status === 'AWARDED') {
      const score = isObj(raw.score) ? raw.score : {};
      const duration = String(score.duration ?? 'REGULAR');
      const regulation =
        duration === 'REGULAR'
          ? scorePair(score.fullTime)
          : scorePair(score.regularTime);
      if (regulation === null) {
        fail('NO_REGULATION_SCORE', duration);
      } else {
        result = {
          kind:
            status === 'AWARDED' ? 'ADMINISTRATIVE_AWARD' : 'REGULATION_FINAL',
          homeGoals: regulation.home,
          awayGoals: regulation.away,
          wentBeyondRegulation: duration !== 'REGULAR',
        };
      }
    }
    const stage = String(raw.stage ?? '');
    observations.push({
      externalMatchId: id,
      stageCode: stage === PROVIDER_REGULAR_SEASON ? regularSeasonStage : stage,
      homeTeam: { externalId: String(home.id), name: home.name },
      awayTeam: { externalId: String(away.id), name: away.name },
      kickoff: {
        scheduledKickoffAt: kickoff.value,
        kickoffPrecision: 'EXACT_TIME',
      },
      status: scheduleStatus,
      // TIMED = kickoff time confirmed; SCHEDULED = provisional slot, never publishable.
      isConfirmed: status !== 'SCHEDULED',
      result,
    });
  }
  return { season, observations, anomalies };
}
