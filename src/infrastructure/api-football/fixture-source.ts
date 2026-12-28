import { createHash } from 'node:crypto';
import {
  FixtureBatch,
  FixtureSource,
} from '../../application/ports/fixture-source';
import { ApiFootballClient, FINISHED_STATUSES } from './api-client';
import {
  API_FOOTBALL_MAPPER_VERSION,
  finishedFixtureId,
  mapFixtures,
} from './fixture-mapper';

/** Finished matches of a league season, in one request. */
export class ApiFootballFixtureSource implements FixtureSource {
  readonly providerCode = 'API_FOOTBALL';
  readonly toolVersion = `${API_FOOTBALL_MAPPER_VERSION}; statuses=${FINISHED_STATUSES.join(',')}`;
  /** Finished fixture ids of the seasons fetched so far, keyed by "<league>-<season>". */
  readonly finished = new Map<string, readonly string[]>();

  constructor(private readonly client: ApiFootballClient) {}

  async fetchSeason(league: string, season: number): Promise<FixtureBatch> {
    const reply = await this.client.get({ kind: 'season', league, season });
    this.finished.set(
      `${league}-${season}`,
      reply.items.map(finishedFixtureId).filter((id) => id !== null),
    );
    return {
      requestPath: reply.requestPath,
      sha256: createHash('sha256').update(reply.body).digest('hex'),
      byteSize: reply.body.byteLength,
      mediaType: 'application/json',
      httpStatus: 200,
      ...mapFixtures(reply.items, { league, season }),
    };
  }
}
