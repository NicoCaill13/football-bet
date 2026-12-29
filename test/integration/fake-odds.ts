/**
 * Preloaded before collect-odds: answers from FAKE_FIXTURES, a JSON list of
 * { id, date, home, away }, without any network. FAKE_REFUSE refuses the odds calls.
 */
export {};

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void) =>
  realSetTimeout(fn, 0)) as unknown as typeof setTimeout;

interface Fake {
  id: number;
  date: string;
  home: number;
  away: number;
}
const fixtures = JSON.parse(process.env.FAKE_FIXTURES ?? '[]') as Fake[];
const values = (prices: Record<string, string>) =>
  Object.entries(prices).map(([value, odd]) => ({ value, odd }));
const RESULT = {
  id: 1,
  values: values({ Home: '2.10', Draw: '3.40', Away: '3.60' }),
};
const GOALS = {
  id: 5,
  values: values({ 'Over 2.5': '1.90', 'Under 2.5': '1.95' }),
};
const BTTS = { id: 8, values: values({ Yes: '1.80', No: '2.00' }) };

globalThis.fetch = (input) => {
  const url = new URL(String(input));
  const isOdds = url.pathname === '/odds';
  const response = isOdds
    ? fixtures
        .filter((f) => String(f.id) === url.searchParams.get('fixture'))
        .map((f) => ({
          fixture: { id: f.id },
          update: process.env.FAKE_UPDATE,
          bookmakers: [
            { id: 4, bets: [RESULT, GOALS] },
            { id: 8, bets: [RESULT, GOALS, BTTS] },
          ],
        }))
    : fixtures
        .filter((f) => f.date.startsWith(url.searchParams.get('date') ?? '-'))
        .map((f) => ({
          fixture: { id: f.id, date: f.date, status: { short: 'NS' } },
          league: { id: 39 },
          teams: { home: { id: f.home }, away: { id: f.away } },
        }));
  return Promise.resolve(
    Response.json(
      isOdds && process.env.FAKE_REFUSE
        ? { errors: { requests: 'limit reached' } }
        : {
            errors: [],
            results: response.length,
            paging: { current: 1, total: 1 },
            response,
          },
    ),
  );
};
