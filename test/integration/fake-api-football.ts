/**
 * Preloaded by the CLI tests: replaces the network with synthetic API-Football replies. Each
 * league season holds 12 finished fixtures of 4 clubs, one finished play-off against a fifth club and one match in
 * play, delivered although the filter excludes it. Waits are skipped.
 * FAKE_APIFB_SCORE changes the home goals; FAKE_APIFB_REFUSE answers a plan error.
 */
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void) =>
  realSetTimeout(fn, 0)) as unknown as typeof setTimeout;

const HOME_GOALS = Number(process.env.FAKE_APIFB_SCORE ?? 2);

function season(league: number, year: number) {
  const items: object[] = [];
  const add = (h: number, a: number, round: string, status: string) => {
    const n = items.length;
    items.push({
      fixture: {
        id: league * 1000 + n,
        date: new Date(Date.UTC(year, 7, 5 + 7 * n, 19)).toISOString(),
        status: { short: status },
      },
      league: { id: league, season: year, round },
      teams: Object.fromEntries(
        [
          ['home', h],
          ['away', a],
        ].map(([side, i]) => [
          side,
          { id: league * 10 + Number(i), name: `Synthetic ${league} ${i}` },
        ]),
      ),
      goals: { home: HOME_GOALS, away: n % 3 },
      score: { fulltime: { home: HOME_GOALS, away: n % 3 } },
    });
  };
  for (let h = 0; h < 4; h++)
    for (let a = 0; a < 4; a++)
      if (h !== a) add(h, a, `Regular Season - ${items.length + 1}`, 'FT');
  add(0, 9, 'Relegation Round', 'FT');
  add(1, 2, 'Regular Season - 14', '2H');
  return items as { fixture: { id: number } }[];
}

/** Statistics are delivered for every match but the play-off. */
const withDetails = (item: { fixture: { id: number } }) => ({
  ...item,
  events: [],
  statistics: [0, 1].map((i) => ({
    team: { id: i },
    statistics:
      item.fixture.id % 1000 === 12
        ? []
        : [{ type: 'expected_goals', value: '1.25' }],
  })),
});

globalThis.fetch = (input) => {
  const q = new URL(String(input)).searchParams;
  const ids = (q.get('ids') ?? q.get('id'))?.split('-').map(Number);
  const response = ids
    ? season(Math.floor(ids[0] / 1000), 2023)
        .filter((i) => ids.includes(i.fixture.id))
        .map(withDetails)
    : season(Number(q.get('league')), Number(q.get('season')));
  return Promise.resolve(
    Response.json(
      process.env.FAKE_APIFB_REFUSE
        ? { errors: { plan: 'season not in plan' } }
        : {
            errors: [],
            results: response.length,
            paging: { current: 1, total: 1 },
            response,
          },
    ),
  );
};

/** Module scope: the other preloaded files declare the same names. */
export {};
