/**
 * football-data.org v4 client restricted to PRE-MATCH endpoints by an allowlist checked BEFORE
 * any network call. Live endpoints and live statuses are refused; there is no polling loop.
 * The API key is sent in a header only and never appears in errors, logs or reports.
 */
export const FOOTBALL_DATA_ORG_BASE_URL = 'https://api.football-data.org';

/** Free-tier competition codes used by the engine (UEL / UECL are paid: not requested). */
export const ALLOWED_COMPETITION_CODES = [
  'FL1',
  'PD',
  'PL',
  'SA',
  'BL1',
  'CL',
  // Context leagues: club strengths only, never forecast.
  'PPL',
  'DED',
] as const;
export type AllowedCompetitionCode = (typeof ALLOWED_COMPETITION_CODES)[number];

/**
 * Pre-match or completed status filters only (provider enum, checked 2026-12-22). LIVE, IN_PLAY
 * and PAUSED are refused; AWARDED is not a valid provider filter value.
 */
export const ALLOWED_STATUSES = [
  'SCHEDULED',
  'TIMED',
  'FINISHED',
  'POSTPONED',
  'SUSPENDED',
  'CANCELLED',
] as const;
export type AllowedStatus = (typeof ALLOWED_STATUSES)[number];

export type ApiRequest =
  | { readonly kind: 'competition'; readonly code: AllowedCompetitionCode }
  | {
      readonly kind: 'matches';
      readonly code: AllowedCompetitionCode;
      readonly season: number;
      readonly statuses: readonly AllowedStatus[];
    };

export class ForbiddenRequestError extends Error {}

const PATH_ALLOWLIST: readonly RegExp[] = [
  /^\/v4\/competitions\/(FL1|PD|PL|SA|BL1|CL|PPL|DED)$/,
  /^\/v4\/competitions\/(FL1|PD|PL|SA|BL1|CL|PPL|DED)\/matches$/,
];

/**
 * Last check on the final URL: host, path and query parameters must all be allowed. Called by
 * the client right before fetch, so a bug upstream can never reach a live endpoint.
 */
export function assertAllowedUrl(url: URL): void {
  if (url.origin !== FOOTBALL_DATA_ORG_BASE_URL) {
    throw new ForbiddenRequestError('Host not allowed.');
  }
  if (!PATH_ALLOWLIST.some((r) => r.test(url.pathname))) {
    throw new ForbiddenRequestError(`Path not allowed: ${url.pathname}`);
  }
  for (const [key, value] of url.searchParams) {
    if (key === 'season') {
      if (!/^\d{4}$/.test(value)) {
        throw new ForbiddenRequestError('Invalid season parameter.');
      }
    } else if (key === 'status') {
      const statuses = value.split(',');
      if (
        statuses.length === 0 ||
        !statuses.every((s) =>
          (ALLOWED_STATUSES as readonly string[]).includes(s),
        )
      ) {
        throw new ForbiddenRequestError(`Status not allowed: ${value}`);
      }
    } else {
      throw new ForbiddenRequestError(`Query parameter not allowed: ${key}`);
    }
  }
  if (url.pathname.endsWith('/matches') && !url.searchParams.has('status')) {
    // Without a status filter the provider would also return matches in play.
    throw new ForbiddenRequestError('A status filter is mandatory.');
  }
}

export function buildUrl(request: ApiRequest): URL {
  if (
    !(ALLOWED_COMPETITION_CODES as readonly string[]).includes(request.code)
  ) {
    throw new ForbiddenRequestError(`Competition not allowed: ${request.code}`);
  }
  if (request.kind === 'competition') {
    return new URL(
      `/v4/competitions/${request.code}`,
      FOOTBALL_DATA_ORG_BASE_URL,
    );
  }
  const url = new URL(
    `/v4/competitions/${request.code}/matches`,
    FOOTBALL_DATA_ORG_BASE_URL,
  );
  url.searchParams.set('season', String(request.season));
  url.searchParams.set('status', request.statuses.join(','));
  assertAllowedUrl(url);
  return url;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: Uint8Array;
  readonly url: string;
}

export interface HttpResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type FetchLike = (
  url: string,
  init: { readonly method: 'GET'; readonly headers: Record<string, string> },
) => Promise<HttpResponseLike>;

export interface ClientOptions {
  readonly apiKey: string;
  readonly fetch: FetchLike;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Minimum spacing between calls (free tier: 10 calls per minute). */
  readonly minIntervalMs: number;
}

export const FREE_TIER_MIN_INTERVAL_MS = 6_500;

export class FootballDataOrgClient {
  private lastCallAt = -Infinity;

  constructor(private readonly options: ClientOptions) {
    if (options.apiKey.trim().length === 0) {
      throw new Error('football-data.org API key is empty.');
    }
  }

  async get(request: ApiRequest): Promise<ApiResponse> {
    const url = buildUrl(request);
    assertAllowedUrl(url);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const wait =
        this.lastCallAt + this.options.minIntervalMs - this.options.now();
      if (wait > 0) await this.options.sleep(wait);
      this.lastCallAt = this.options.now();
      const response = await this.options.fetch(url.toString(), {
        method: 'GET',
        headers: { 'X-Auth-Token': this.options.apiKey },
      });
      if (response.status === 429 && attempt === 0) {
        const reset = Number(
          response.headers.get('X-RequestCounter-Reset') ?? '60',
        );
        await this.options.sleep((Number.isFinite(reset) ? reset : 60) * 1000);
        continue;
      }
      return {
        status: response.status,
        body: new Uint8Array(await response.arrayBuffer()),
        url: url.pathname + url.search,
      };
    }
    throw new Error(
      'football-data.org rate limit still exceeded after one retry.',
    );
  }
}
