import {
  assertAllowedUrl,
  buildUrl,
  FootballDataOrgClient,
  ForbiddenRequestError,
  HttpResponseLike,
} from './api-client';
import { readFootballDataOrgApiKey } from './api-key';

const response = (
  status: number,
  body = '{}',
  reset?: string,
): HttpResponseLike => ({
  status,
  headers: {
    get: (n: string) =>
      n === 'X-RequestCounter-Reset' ? (reset ?? null) : null,
  },
  arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
});

function client(fetchImpl: jest.Mock) {
  let now = 0;
  const sleeps: number[] = [];
  const c = new FootballDataOrgClient({
    apiKey: 'test-key',
    fetch: fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    now: () => now,
    minIntervalMs: 6_500,
  });
  return { c, sleeps };
}

describe('football-data.org allowlist (no live endpoint)', () => {
  it.each([
    'https://api.football-data.org/v4/matches',
    'https://api.football-data.org/v4/matches?status=LIVE',
    'https://api.football-data.org/v4/competitions/FL1/matches?season=2026&status=IN_PLAY',
    'https://api.football-data.org/v4/competitions/FL1/matches?season=2026&status=TIMED,PAUSED',
    'https://api.football-data.org/v4/competitions/FL1/matches?season=2026&status=LIVE',
    'https://api.football-data.org/v4/competitions/FL1/matches?season=2026',
    'https://api.football-data.org/v4/competitions/FL1/matches?status=TIMED&dateFrom=2026-12-22',
    'https://api.football-data.org/v4/competitions/EL/matches?season=2026&status=TIMED',
    // Provider code UCL is the Conference League, never the Champions League (CL).
    'https://api.football-data.org/v4/competitions/UCL/matches?season=2026&status=TIMED',
    'https://api.football-data.org/v4/competitions/UCL',
    'https://api.football-data.org/v4/competitions/EL',
    'https://api.football-data.org/v4/competitions/ELC/matches?season=2025&status=FINISHED',
    'https://api.football-data.org/v4/competitions/PPL/matches?season=2025&status=LIVE',
    'https://api.football-data.org/v4/competitions/FL1/teams',
    'https://api.football-data.org/v4/teams/524/matches?status=TIMED',
    'https://evil.example.org/v4/competitions/FL1/matches?season=2026&status=TIMED',
  ])('refuses %s', (raw) => {
    expect(() => assertAllowedUrl(new URL(raw))).toThrow(ForbiddenRequestError);
  });

  it.each(['PPL', 'DED'])('allows the %s context league', (code) => {
    expect(() =>
      assertAllowedUrl(
        new URL(
          `https://api.football-data.org/v4/competitions/${code}/matches?season=2025&status=FINISHED`,
        ),
      ),
    ).not.toThrow();
  });

  it('builds the only allowed matches request, with a mandatory pre-match status filter', () => {
    const url = buildUrl({
      kind: 'matches',
      code: 'FL1',
      season: 2026,
      statuses: ['SCHEDULED', 'TIMED', 'FINISHED'],
    });
    expect(url.toString()).toBe(
      'https://api.football-data.org/v4/competitions/FL1/matches?season=2026&status=SCHEDULED%2CTIMED%2CFINISHED',
    );
  });

  it('never calls the network for a refused request', async () => {
    const fetchImpl = jest.fn();
    const { c } = client(fetchImpl);
    await expect(
      c.get({
        kind: 'matches',
        code: 'FL1',
        season: 2026,
        statuses: ['IN_PLAY' as never],
      }),
    ).rejects.toThrow(ForbiddenRequestError);
    await expect(
      c.get({ kind: 'competition', code: 'EL' as never }),
    ).rejects.toThrow(ForbiddenRequestError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('spaces calls for the free tier and retries once after a 429', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(429, '{}', '12'))
      .mockResolvedValueOnce(response(200));
    const { c, sleeps } = client(fetchImpl);
    const req = { kind: 'competition', code: 'FL1' } as const;
    await c.get(req);
    await c.get(req);
    expect(sleeps).toEqual([6_500, 12_000, 6_500].slice(0, sleeps.length));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[0][1].headers['X-Auth-Token']).toBe('test-key');
  });
});

describe('readFootballDataOrgApiKey', () => {
  it('reads the variable, never echoes the key in errors', () => {
    expect(
      readFootballDataOrgApiKey({ FOOTBALL_DATA_ORG_API_KEY: ' abc ' }),
    ).toBe('abc');
    try {
      readFootballDataOrgApiKey({});
      fail('expected an error');
    } catch (e) {
      expect(String(e)).not.toMatch(/abc/);
    }
  });
});
