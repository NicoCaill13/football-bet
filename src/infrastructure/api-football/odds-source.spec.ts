import { buildUrl, ForbiddenRequestError } from './api-client';
import { mapNotStarted, mapOdds } from './odds-source';

const fixture = (id: number, short: string, league = 39) => ({
  fixture: { id, date: '2027-01-02T15:00:00+00:00', status: { short } },
  league: { id: league },
  teams: { home: { id: 1 }, away: { id: 2 } },
  goals: { home: 3, away: 0 },
});
const bet = (id: number, values: Record<string, string>) => ({
  id,
  values: Object.entries(values).map(([value, odd]) => ({ value, odd })),
});
const RESULT = bet(1, { Home: '2.00', Draw: '3.50', Away: '3.75' });
const GOALS = bet(5, {
  'Over 2.25': '1.70',
  'Over 2.5': '1.90',
  'Under 2.5': '1.95',
  'Over 2.75': '2.10',
});
const BTTS = bet(8, { Yes: '1.80', No: '2.00' });
const odds = (changes: object = {}) => [
  {
    fixture: { id: 7 },
    update: '2027-01-02T10:00:00+02:00',
    bookmakers: [
      { id: 4, bets: [RESULT, GOALS] },
      { id: 8, bets: [RESULT, GOALS, BTTS] },
      { id: 99, bets: [RESULT] },
    ],
    ...changes,
  },
];

describe('pre-match requests', () => {
  it('asks for not-started fixtures only, and never for live odds', () => {
    expect(buildUrl({ kind: 'not-started', date: '2027-01-02' }).href).toBe(
      'https://v3.football.api-sports.io/fixtures?date=2027-01-02&status=NS&timezone=UTC',
    );
    expect(buildUrl({ kind: 'odds', fixtureId: '7' }).href).toBe(
      'https://v3.football.api-sports.io/odds?fixture=7',
    );
    expect(() => buildUrl({ kind: 'odds', fixtureId: 'live' })).toThrow(
      ForbiddenRequestError,
    );
    expect(() => buildUrl({ kind: 'not-started', date: 'today' })).toThrow(
      ForbiddenRequestError,
    );
  });
});

describe('mapNotStarted', () => {
  it('drops every other status, delivered although filtered out', () => {
    const items = ['NS', 'TBD', '1H', 'HT', 'FT', 'PST', 'CANC', '??'].map(
      (s, i) => fixture(i, s),
    );
    expect(mapNotStarted(items)).toEqual([
      {
        externalId: '0',
        competitionCode: 'PL',
        kickoffAt: Date.parse('2027-01-02T15:00:00Z'),
        homeExternalId: '1',
        awayExternalId: '2',
      },
    ]);
  });

  it('ignores the other leagues', () => {
    expect(mapNotStarted([fixture(1, 'NS', 999)])).toEqual([]);
  });
});

describe('mapOdds', () => {
  it('keeps the two bookmakers apart and reports the BTTS Pinnacle lacks', () => {
    const read = mapOdds(odds(), '7');
    expect(read?.quotes.map((q) => `${q.operator} ${q.market}`)).toEqual([
      'PINNACLE MATCH_RESULT',
      'PINNACLE OVER_UNDER_2_5',
      'BET365 MATCH_RESULT',
      'BET365 OVER_UNDER_2_5',
      'BET365 BTTS',
    ]);
    expect(read?.missing).toEqual(['PINNACLE BTTS']);
    expect(read?.sourceUpdatedAt).toBe(Date.parse('2027-01-02T08:00:00Z'));
  });

  it('reads the 2.5 line only', () => {
    expect(mapOdds(odds(), '7')?.quotes[1].prices).toEqual({
      OVER: '1.9',
      UNDER: '1.95',
    });
  });

  it.each([
    ['without a draw', bet(1, { Home: '2', Away: '3' })],
    ['with a price of 1', bet(1, { Home: '1.00', Draw: '3', Away: '3' })],
    [
      'with two home prices',
      { id: 1, values: [...RESULT.values, RESULT.values[0]] },
    ],
  ])('never stores a market %s', (_, bad) => {
    const read = mapOdds(odds({ bookmakers: [{ id: 4, bets: [bad] }] }), '7');
    expect(read?.quotes).toEqual([]);
    expect(read?.missing).toHaveLength(6);
  });

  it('refuses an update time without an offset, and another fixture', () => {
    expect(() => mapOdds(odds({ update: '2027-01-02T10:00:00' }), '7')).toThrow(
      'MISSING_TIME_ZONE',
    );
    expect(() => mapOdds(odds(), '8')).toThrow('another fixture');
  });

  it('accepts an empty answer as "no odds"', () => {
    expect(mapOdds([], '7')).toBeNull();
  });
});
