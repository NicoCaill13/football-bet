/**
 * API-Football v3 client, restricted by an allowlist checked BEFORE any network call to FINISHED
 * fixtures, fixtures NOT STARTED and pre-match odds: no live endpoint, no live status, no polling
 * loop. The key is sent in a header
 * only, to one fixed host, and never appears in errors, logs or reports.
 */
export const API_FOOTBALL_BASE_URL = 'https://v3.football.api-sports.io';

/**
 * Finished statuses: 90 minutes, extra time, penalties, abandoned, awarded, walkover. The season
 * request always carries this filter, so a match in play is never even delivered.
 */
export const FINISHED_STATUSES = [
  'FT',
  'AET',
  'PEN',
  'ABD',
  'AWD',
  'WO',
] as const;

/** Most fixtures of one grouped details request. Grouping is refused on the free plan. */
export const MAX_GROUPED_FIXTURES = 20;

export type ApiFootballRequest =
  | {
      readonly kind: 'season';
      readonly league: string;
      readonly season: number;
    }
  | { readonly kind: 'details'; readonly fixtureIds: readonly string[] }
  /** Fixtures of one UTC day, not started: a match in play is never even delivered. */
  | { readonly kind: 'not-started'; readonly date: string }
  /** Pre-match odds of one fixture (not the live odds endpoint). */
  | { readonly kind: 'odds'; readonly fixtureId: string };

export class ForbiddenRequestError extends Error {}
/** The call budget of the run is spent: what is left is for a later run. */
export class CallBudgetError extends Error {}

export function buildUrl(request: ApiFootballRequest): URL {
  if (request.kind === 'odds') {
    if (!/^\d+$/.test(request.fixtureId))
      throw new ForbiddenRequestError('Invalid fixture id.');
    const odds = new URL('/odds', API_FOOTBALL_BASE_URL);
    odds.searchParams.set('fixture', request.fixtureId);
    return odds;
  }
  const url = new URL('/fixtures', API_FOOTBALL_BASE_URL);
  if (request.kind === 'not-started') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(request.date))
      throw new ForbiddenRequestError('Invalid date.');
    url.searchParams.set('date', request.date);
    url.searchParams.set('status', 'NS');
    url.searchParams.set('timezone', 'UTC');
    return url;
  }
  if (request.kind === 'season') {
    if (!/^\d+$/.test(request.league) || !/^\d{4}$/.test(`${request.season}`))
      throw new ForbiddenRequestError('Invalid league or season.');
    url.searchParams.set('league', request.league);
    url.searchParams.set('season', String(request.season));
    url.searchParams.set('status', FINISHED_STATUSES.join('-'));
    return url;
  }
  const ids = request.fixtureIds;
  if (
    ids.length === 0 ||
    ids.length > MAX_GROUPED_FIXTURES ||
    !ids.every((id) => /^\d+$/.test(id))
  )
    throw new ForbiddenRequestError('Invalid fixture ids.');
  url.searchParams.set(ids.length === 1 ? 'id' : 'ids', ids.join('-'));
  return url;
}

export interface HttpResponseLike {
  readonly status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type FetchLike = (
  url: string,
  init: {
    readonly method: 'GET';
    readonly headers: Readonly<Record<string, string>>;
    readonly signal: AbortSignal;
  },
) => Promise<HttpResponseLike>;

export interface ApiFootballClientOptions {
  readonly apiKey: string;
  readonly fetch: FetchLike;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly minIntervalMs: number;
  /** Every HTTP call counts, retries included. */
  readonly maxCalls: number;
}

/** 10 calls per minute on the free plan. */
export const FREE_PLAN_MIN_INTERVAL_MS = 6_500;
/** Covers the whole exchange, body included. */
export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_RETRIES = 2;
export const RETRY_BASE_DELAY_MS = 10_000;
/** The per-minute counter has reset after this wait. */
export const RATE_LIMIT_WAIT_MS = 61_000;

export interface ApiFootballReply {
  readonly requestPath: string;
  readonly body: Uint8Array;
  /** `response` array of the provider envelope, validated as complete. */
  readonly items: readonly unknown[];
}

export class ApiFootballClient {
  private lastCallAt = -Infinity;
  private count = 0;

  constructor(private readonly options: ApiFootballClientOptions) {
    if (options.apiKey.trim().length === 0)
      throw new Error('API-Football key is empty.');
  }

  get calls(): number {
    return this.count;
  }

  /**
   * One retry after a per-minute limit, up to MAX_RETRIES after a network error, a timeout or a
   * 5xx. Anything but a complete, error-free answer throws.
   */
  async get(request: ApiFootballRequest): Promise<ApiFootballReply> {
    const url = buildUrl(request);
    const requestPath = url.pathname + url.search;
    let limited = false;
    let failures = 0;
    for (;;) {
      let status: number;
      let body: Uint8Array;
      try {
        const response = await this.send(url);
        status = response.status;
        body = new Uint8Array(await response.arrayBuffer());
      } catch (error) {
        if (error instanceof CallBudgetError || failures >= MAX_RETRIES)
          throw this.safe(error);
        await this.options.sleep(RETRY_BASE_DELAY_MS * 2 ** failures++);
        continue;
      }
      if (status >= 500 && failures < MAX_RETRIES) {
        await this.options.sleep(RETRY_BASE_DELAY_MS * 2 ** failures++);
        continue;
      }
      const envelope = status === 200 ? readEnvelope(body) : null;
      const rateLimited = status === 429 || envelope?.errors.rateLimit;
      if (rateLimited && !limited) {
        limited = true;
        await this.options.sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      if (!envelope) throw new Error(`${requestPath}: HTTP ${status}.`);
      const errors = Object.entries(envelope.errors);
      if (errors.length > 0)
        throw this.safe(
          new Error(
            `${requestPath}: ${errors.map(([k, v]) => `${k}: ${v}`).join('; ')}`,
          ),
        );
      return { requestPath, body, items: envelope.items };
    }
  }

  private async send(url: URL): Promise<HttpResponseLike> {
    const { apiKey, fetch, minIntervalMs, maxCalls, now, sleep } = this.options;
    if (this.count >= maxCalls)
      throw new CallBudgetError(`Call budget spent (${maxCalls}).`);
    const wait = this.lastCallAt + minIntervalMs - now();
    if (wait > 0) await sleep(wait);
    this.lastCallAt = now();
    this.count += 1;
    return fetch(url.toString(), {
      method: 'GET',
      headers: { 'x-apisports-key': apiKey },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  /** Provider and network messages are repeated without the key, should they ever quote it. */
  private safe(error: unknown): Error {
    if (error instanceof CallBudgetError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new Error(message.replaceAll(this.options.apiKey, '[key]'));
  }
}

/** The provider answers 200 even for refused requests: the causes are in `errors`. */
function readEnvelope(body: Uint8Array): {
  readonly errors: Readonly<Record<string, string>>;
  readonly items: readonly unknown[];
} {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(body).toString('utf8'));
  } catch {
    return { errors: { payload: 'invalid JSON' }, items: [] };
  }
  const { errors, response, results, paging } = (raw ?? {}) as Record<
    string,
    unknown
  >;
  if (errors && Object.keys(errors).length > 0)
    return {
      errors: Object.fromEntries(
        Object.entries(errors).map(([k, v]) => [k, String(v)]),
      ),
      items: [],
    };
  if (!Array.isArray(response) || results !== response.length)
    return { errors: { payload: 'incomplete answer' }, items: [] };
  if ((paging as { total?: unknown } | undefined)?.total !== 1)
    return { errors: { payload: 'unexpected paging' }, items: [] };
  return { errors: {}, items: response };
}
