import {
  ApiFootballClient,
  buildUrl,
  CallBudgetError,
  FetchLike,
  ForbiddenRequestError,
} from './api-client';
import { readApiFootballKey } from './api-key';

const KEY = 'secret-test-key';
const SEASON = { kind: 'season', league: '94', season: 2023 } as const;
const ok = (items: unknown[], over: object = {}) => ({
  errors: [],
  results: items.length,
  paging: { current: 1, total: 1 },
  response: items,
  ...over,
});

function harness(
  replies: (object | Error | { http: number })[],
  maxCalls = 100,
) {
  let now = 0;
  const sleeps: number[] = [];
  const calls: { url: string; headers: Readonly<Record<string, string>> }[] =
    [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, headers: init.headers });
    const reply = replies[Math.min(calls.length, replies.length) - 1];
    if (reply instanceof Error) return Promise.reject(reply);
    const status = 'http' in reply ? reply.http : 200;
    return Promise.resolve(new Response(JSON.stringify(reply), { status }));
  };
  const client = new ApiFootballClient({
    apiKey: KEY,
    fetch,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    now: () => now,
    minIntervalMs: 6_500,
    maxCalls,
  });
  return { client, calls, sleeps };
}

describe('API-Football requests', () => {
  it('asks a season for finished matches only, on the fixed host', () => {
    expect(buildUrl(SEASON).toString()).toBe(
      'https://v3.football.api-sports.io/fixtures?league=94&season=2023&status=FT-AET-PEN-ABD-AWD-WO',
    );
  });

  it('asks details one by one, or grouped by 20 at most', () => {
    const url = (fixtureIds: string[]) =>
      buildUrl({ kind: 'details', fixtureIds }).search;
    expect(url(['1'])).toBe('?id=1');
    expect(url(['1', '2'])).toBe('?ids=1-2');
    expect(() => url([])).toThrow(ForbiddenRequestError);
    expect(() => url(Array<string>(21).fill('1'))).toThrow(
      ForbiddenRequestError,
    );
    expect(() => url(['1&live=all'])).toThrow(ForbiddenRequestError);
  });

  it('refuses a league or a season that is not a number', () => {
    expect(() => buildUrl({ ...SEASON, league: '94&live=all' })).toThrow(
      ForbiddenRequestError,
    );
    expect(() => buildUrl({ ...SEASON, season: 23 })).toThrow(
      ForbiddenRequestError,
    );
  });
});

describe('ApiFootballClient', () => {
  it('sends the key in the header only, and spaces the calls', async () => {
    const h = harness([ok([1, 2])]);
    expect((await h.client.get(SEASON)).items).toEqual([1, 2]);
    await h.client.get(SEASON);
    expect(h.calls[0].headers).toEqual({ 'x-apisports-key': KEY });
    expect(h.calls[0].url).not.toContain(KEY);
    expect(h.sleeps).toEqual([6_500]);
  });

  it('turns a 200 answer with errors into a failure, without the key', async () => {
    const h = harness([{ errors: { plan: `refused for ${KEY}` } }]);
    const error = await h.client.get(SEASON).catch((e: Error) => e);
    expect(String(error)).toContain('plan: refused for [key]');
    expect(String(error)).not.toContain(KEY);
  });

  it.each([
    ['a missing list', { errors: [], results: 1 }],
    ['a truncated list', ok([1], { results: 2 })],
    ['several pages', ok([1], { paging: { current: 1, total: 2 } })],
  ])('refuses %s', async (_, reply) => {
    await expect(harness([reply]).client.get(SEASON)).rejects.toThrow(
      'payload',
    );
  });

  it('retries once after the per-minute limit', async () => {
    const limit = { errors: { rateLimit: 'Too many requests' } };
    const h = harness([limit, ok([])]);
    await h.client.get(SEASON);
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps).toContain(61_000);
    await expect(harness([limit]).client.get(SEASON)).rejects.toThrow(
      'rateLimit',
    );
  });

  it('retries a network error and a 5xx twice, then gives up', async () => {
    const h = harness([new Error('reset'), { http: 502 }, ok([])]);
    await h.client.get(SEASON);
    expect(h.calls).toHaveLength(3);
    const down = harness([{ http: 500 }]);
    await expect(down.client.get(SEASON)).rejects.toThrow('HTTP 500');
    expect(down.calls).toHaveLength(3);
  });

  it('never exceeds its call budget, retries included', async () => {
    const h = harness([{ http: 500 }], 2);
    await expect(h.client.get(SEASON)).rejects.toThrow(CallBudgetError);
    expect(h.calls).toHaveLength(2);
    expect(h.client.calls).toBe(2);
  });

  it('requires a key and never shows it', () => {
    expect(() => readApiFootballKey({})).toThrow('API_FOOTBALL_KEY');
    expect(readApiFootballKey({ API_FOOTBALL_KEY: ` ${KEY} ` })).toBe(KEY);
  });
});
