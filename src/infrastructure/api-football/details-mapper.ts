import { Instant, parseInstant } from '../../domain/shared/instant';
import { MatchDetails } from '../../application/ports/match-details-store';
import { finishedFixtureId } from './fixture-mapper';

export const API_FOOTBALL_DETAILS_VERSION = 'apifootball-details-mapper-v1';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

const RED_CARDS: readonly unknown[] = ['Red Card', 'Second Yellow card'];

/**
 * Archived details of one fixture -> team xG and first red cards. What the provider does not
 * give stays null with its reason: never zero, never one side only.
 */
export function mapDetails(content: unknown): MatchDetails {
  const { collectedAt, item: raw } = obj(content);
  const item = obj(raw);
  const externalMatchId = finishedFixtureId(item);
  const collected = parseInstant(String(collectedAt));
  const sides = [obj(item.teams).home, obj(item.teams).away].map(
    (t) => obj(t).id,
  );
  if (
    externalMatchId === null ||
    !collected.ok ||
    !sides.every((id) => typeof id === 'number') ||
    sides[0] === sides[1]
  )
    throw new Error('Not the archived details of a finished fixture.');
  const base = { externalMatchId, collectedAt: collected.value as Instant };
  // Both values would include extra time, or a match not played in full.
  if (obj(obj(item.fixture).status).short !== 'FT')
    return {
      ...base,
      expectedGoals: null,
      dismissals: null,
      gaps: ['NOT_FINISHED_IN_90_MINUTES'],
    };

  const statistics = arr(item.statistics);
  const statistic = (side: unknown, type: string): unknown => {
    const team = statistics.filter((t) => obj(t.team).id === side);
    if (team.length !== 1) return undefined;
    return arr(team[0].statistics).find((s) => s.type === type)?.value;
  };
  const gaps: string[] = [];

  const [home, away] = sides.map((s) => xg(statistic(s, 'expected_goals')));
  const expectedGoals = home !== null && away !== null ? { home, away } : null;
  if (!expectedGoals) gaps.push('NO_TEAM_XG');

  const reds = sides.map((s) => redCards(arr(item.events), s));
  const counts = sides.map((s) => statistic(s, 'Red Cards'));
  let dismissals: MatchDetails['dismissals'] = null;
  // A finished match always has events. Null in delivered statistics is the provider's zero.
  if (arr(item.events).length === 0 || counts.some((c) => c === undefined))
    gaps.push('NO_CARD_DATA');
  else if (
    reds.some((r, i) => r === null || r.length !== Number(counts[i] ?? 0))
  )
    gaps.push('RED_CARDS_DISAGREE');
  else
    dismissals = {
      home: first(reds[0]!),
      away: first(reds[1]!),
    };
  return { ...base, expectedGoals, dismissals, gaps };
}

const first = (minutes: readonly number[]): number | null =>
  minutes.length === 0 ? null : Math.min(...minutes);

function xg(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+(\.\d+)?$/.test(value)) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 100 ? n : null;
}

/** Minute of each dismissal of a team, one per player; 90+3 is 90. Null: unreadable minute. */
function redCards(events: readonly Json[], side: unknown): number[] | null {
  const byPlayer = new Map<unknown, number>();
  for (const [i, e] of events.entries()) {
    if (obj(e.team).id !== side || e.type !== 'Card') continue;
    if (!RED_CARDS.includes(e.detail)) continue;
    const minute = obj(e.time).elapsed;
    if (
      typeof minute !== 'number' ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute > 90
    )
      return null;
    const player = obj(e.player).id ?? `event-${i}`;
    byPlayer.set(player, Math.min(minute, byPlayer.get(player) ?? 90));
  }
  return [...byPlayer.values()];
}
