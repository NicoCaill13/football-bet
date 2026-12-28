import { createHash } from 'node:crypto';
import {
  CalendarFile,
  PlayedFixture,
} from '../../application/ports/calendar-store';
import { seasonLabelFromStartYear } from '../../domain/history/season';
import { parseInstant } from '../../domain/shared/instant';
import { ApiFootballClient } from './api-client';
import { finishedFixtureId } from './fixture-mapper';

export const API_FOOTBALL_CALENDAR_VERSION = 'apifootball-calendar-mapper-v1';

/** Awarded without being played: no fatigue. An abandoned match was played, at least in part. */
const NOT_PLAYED: readonly unknown[] = ['AWD', 'WO'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};

/** Any unreadable fixture stops the import: the calendar would no longer be complete. */
export function mapCalendar(
  items: readonly unknown[],
  expected: { readonly league: string; readonly season: number },
): PlayedFixture[] {
  return items.flatMap((raw) => {
    const item = obj(raw);
    const externalId = finishedFixtureId(item);
    // A match in play is filtered out by the request; it is no part of the past either.
    if (externalId === null) return [];
    const league = obj(item.league);
    const fixture = obj(item.fixture);
    if (NOT_PLAYED.includes(obj(fixture.status).short)) return [];
    const kickoff = parseInstant(String(fixture.date));
    const home = obj(obj(item.teams).home).id;
    const away = obj(obj(item.teams).away).id;
    if (
      String(league.id) !== expected.league ||
      league.season !== expected.season ||
      !kickoff.ok ||
      typeof home !== 'number' ||
      typeof away !== 'number'
    )
      throw new Error(`Unreadable fixture ${externalId}.`);
    return [
      {
        externalId,
        kickoffAt: kickoff.value,
        teamExternalIds: [String(home), String(away)] as const,
      },
    ];
  });
}

export async function fetchCalendar(
  client: ApiFootballClient,
  league: string,
  season: number,
): Promise<CalendarFile> {
  const reply = await client.get({ kind: 'season', league, season });
  return {
    providerCompetitionId: league,
    seasonLabel: seasonLabelFromStartYear(season),
    requestPath: reply.requestPath,
    sha256: createHash('sha256').update(reply.body).digest('hex'),
    byteSize: reply.body.byteLength,
    fixtures: mapCalendar(reply.items, { league, season }),
  };
}
