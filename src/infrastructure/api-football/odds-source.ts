import { createHash } from 'node:crypto';
import { API_FOOTBALL_SEED } from '../../application/fixtures/api-football-reference';
import { MarketCode } from '../../application/ports/market-data-source';
import {
  AnnouncedFixture,
  OddsQuote,
  OddsReading,
  PreMatchOddsSource,
} from '../../application/ports/pre-match-odds';
import { normalizeDecimalOdds } from '../../domain/history/odds';
import { Instant, parseInstant } from '../../domain/shared/instant';
import { ApiFootballClient } from './api-client';

export const API_FOOTBALL_ODDS_VERSION = 'apifootball-odds-mapper-v1';

const OPERATORS = [
  { id: 4, code: 'PINNACLE' },
  { id: 8, code: 'BET365' },
] as const;

/** 90-minute markets. Any other line (2.25, 2.75) is another market and is ignored. */
const MARKETS: readonly {
  readonly id: number;
  readonly code: MarketCode;
  readonly outcomes: Readonly<Record<string, string>>;
}[] = [
  {
    id: 1,
    code: 'MATCH_RESULT',
    outcomes: { Home: 'HOME_WIN', Draw: 'DRAW', Away: 'AWAY_WIN' },
  },
  {
    id: 5,
    code: 'OVER_UNDER_2_5',
    outcomes: { 'Over 2.5': 'OVER', 'Under 2.5': 'UNDER' },
  },
  { id: 8, code: 'BTTS', outcomes: { Yes: 'YES', No: 'NO' } },
];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {};
const arr = (v: unknown): readonly Json[] =>
  Array.isArray(v) ? v.map(obj) : [];

/** Keeps the fixtures of known leagues whose status is exactly "not started". */
export function mapNotStarted(items: readonly unknown[]): AnnouncedFixture[] {
  return items.flatMap((raw) => {
    const item = obj(raw);
    const fixture = obj(item.fixture);
    const code =
      API_FOOTBALL_SEED.competitionMappings[String(obj(item.league).id)];
    if (!code || obj(fixture.status).short !== 'NS') return [];
    const kickoff = parseInstant(String(fixture.date));
    const home = obj(obj(item.teams).home).id;
    const away = obj(obj(item.teams).away).id;
    if (
      typeof fixture.id !== 'number' ||
      !kickoff.ok ||
      typeof home !== 'number' ||
      typeof away !== 'number'
    )
      throw new Error(`Unreadable fixture ${String(fixture.id)}.`);
    return [
      {
        externalId: String(fixture.id),
        competitionCode: code,
        kickoffAt: kickoff.value,
        homeExternalId: String(home),
        awayExternalId: String(away),
      },
    ];
  });
}

export function mapOdds(
  items: readonly unknown[],
  fixtureExternalId: string,
): OddsReading['odds'] {
  if (items.length === 0) return null;
  const item = obj(items[0]);
  if (items.length !== 1 || String(obj(item.fixture).id) !== fixtureExternalId)
    throw new Error(`Odds of another fixture than ${fixtureExternalId}.`);
  // A date without an offset is refused, never assumed to be UTC.
  const updated = parseInstant(String(item.update));
  if (!updated.ok)
    throw new Error(
      `Odds of ${fixtureExternalId}: update time ${updated.error}.`,
    );
  const quotes: OddsQuote[] = [];
  const missing: string[] = [];
  for (const operator of OPERATORS) {
    const bets = arr(item.bookmakers).find((b) => b.id === operator.id)?.bets;
    for (const market of MARKETS) {
      const prices = completePrices(
        arr(arr(bets).find((b) => b.id === market.id)?.values),
        market.outcomes,
      );
      if (prices)
        quotes.push({ operator: operator.code, market: market.code, prices });
      else missing.push(`${operator.code} ${market.code}`);
    }
  }
  return { sourceUpdatedAt: updated.value, quotes, missing };
}

/** Null unless every outcome has exactly one valid price. */
function completePrices(
  values: readonly Json[],
  outcomes: Readonly<Record<string, string>>,
): Record<string, string> | null {
  const prices: Record<string, string> = {};
  for (const [label, outcome] of Object.entries(outcomes)) {
    const found = values.filter((v) => v.value === label);
    const odds =
      found.length === 1 ? normalizeDecimalOdds(String(found[0].odd)) : null;
    if (!odds?.ok) return null;
    prices[outcome] = odds.value;
  }
  return prices;
}

export class ApiFootballOddsSource implements PreMatchOddsSource {
  constructor(private readonly client: ApiFootballClient) {}

  async notStarted(utcDate: string): Promise<readonly AnnouncedFixture[]> {
    // The answer is never kept, not even its hash: only the fixture ids are used.
    const reply = await this.client.get({ kind: 'not-started', date: utcDate });
    return mapNotStarted(reply.items);
  }

  async odds(fixtureExternalId: string, received: () => Promise<Instant>) {
    const reply = await this.client.get({
      kind: 'odds',
      fixtureId: fixtureExternalId,
    });
    const collectedAt = await received();
    return {
      collectedAt,
      read: (): OddsReading => ({
        requestPath: reply.requestPath,
        sha256: createHash('sha256').update(reply.body).digest('hex'),
        byteSize: reply.body.byteLength,
        odds: mapOdds(reply.items, fixtureExternalId),
      }),
    };
  }
}
