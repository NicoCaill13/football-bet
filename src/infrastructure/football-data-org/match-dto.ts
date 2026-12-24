/** football-data.org v4 match, reduced to the fields the engine reads. */
export interface MatchDto {
  readonly status: string;
  readonly stage: string;
  readonly utcDate: string;
  readonly season: {
    readonly startDate: string;
    readonly endDate: string;
  } | null;
  /** null for a knockout slot whose team is not known yet. */
  readonly homeTeam: TeamDto | null;
  readonly awayTeam: TeamDto | null;
  readonly score: {
    readonly duration: string;
    readonly fullTime: ScoreDto | null;
    readonly regularTime: ScoreDto | null;
  };
}

export interface TeamDto {
  readonly id: string;
  readonly name: string;
}

export interface ScoreDto {
  readonly home: number;
  readonly away: number;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isGoal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Raw matches of a /matches payload, or null when the payload has another shape. */
export const readMatches = (payload: unknown): readonly unknown[] | null =>
  isObj(payload) && Array.isArray(payload.matches) ? payload.matches : null;

export const readMatchId = (raw: unknown): string | null =>
  isObj(raw) && raw.id !== undefined && raw.id !== null
    ? String(raw.id)
    : null;

/**
 * Reads one match without rejecting it: an absent or malformed optional part is null, and the
 * mapper decides which anomaly it is. One bad match never discards the others.
 */
export function readMatch(raw: unknown): MatchDto {
  const match = isObj(raw) ? raw : {};
  const score = isObj(match.score) ? match.score : {};
  return {
    status: String(match.status),
    stage: String(match.stage ?? ''),
    utcDate: String(match.utcDate),
    season: readSeason(match.season),
    homeTeam: readTeam(match.homeTeam),
    awayTeam: readTeam(match.awayTeam),
    score: {
      duration: String(score.duration ?? 'REGULAR'),
      fullTime: readScore(score.fullTime),
      regularTime: readScore(score.regularTime),
    },
  };
}

const readSeason = (v: unknown): MatchDto['season'] =>
  isObj(v) && typeof v.startDate === 'string' && typeof v.endDate === 'string'
    ? { startDate: v.startDate, endDate: v.endDate }
    : null;

const readTeam = (v: unknown): TeamDto | null =>
  isObj(v) && v.id !== null && v.id !== undefined && typeof v.name === 'string'
    ? { id: String(v.id), name: v.name }
    : null;

const readScore = (v: unknown): ScoreDto | null =>
  isObj(v) && isGoal(v.home) && isGoal(v.away)
    ? { home: v.home, away: v.away }
    : null;
