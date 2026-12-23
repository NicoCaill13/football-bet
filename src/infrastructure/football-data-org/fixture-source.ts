import { createHash } from 'node:crypto';
import { REGULAR_SEASON_STAGE } from '../../application/history/history-reference';
import {
  FixtureBatch,
  FixtureSource,
} from '../../application/ports/fixture-source';
import {
  AllowedCompetitionCode,
  ALLOWED_COMPETITION_CODES,
  ALLOWED_STATUSES,
  FootballDataOrgClient,
} from './api-client';
import {
  FOOTBALL_DATA_ORG_MAPPER_VERSION,
  mapMatchesPayload,
} from './match-mapper';

/** football-data.org pre-match calendar source; one request per competition season. */
export class FootballDataOrgFixtureSource implements FixtureSource {
  readonly providerCode = 'FOOTBALL_DATA_ORG';
  readonly toolVersion = `${FOOTBALL_DATA_ORG_MAPPER_VERSION}; statuses=${ALLOWED_STATUSES.join(',')}`;

  constructor(private readonly client: FootballDataOrgClient) {}

  async fetchSeason(
    providerCompetitionCode: string,
    seasonStartYear: number,
  ): Promise<FixtureBatch> {
    if (
      !(ALLOWED_COMPETITION_CODES as readonly string[]).includes(
        providerCompetitionCode,
      )
    ) {
      throw new Error(`Competition not allowed: ${providerCompetitionCode}`);
    }
    const response = await this.client.get({
      kind: 'matches',
      code: providerCompetitionCode as AllowedCompetitionCode,
      season: seasonStartYear,
      statuses: ALLOWED_STATUSES,
    });
    const base = {
      requestPath: response.url,
      sha256: createHash('sha256').update(response.body).digest('hex'),
      byteSize: response.body.byteLength,
      mediaType: 'application/json',
      httpStatus: response.status,
    };
    if (response.status !== 200) {
      return { ...base, season: null, observations: [], anomalies: [] };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(response.body).toString('utf8'));
    } catch {
      return {
        ...base,
        season: null,
        observations: [],
        anomalies: [
          { externalMatchId: null, code: 'INVALID_JSON', detail: '' },
        ],
      };
    }
    return { ...base, ...mapMatchesPayload(payload, REGULAR_SEASON_STAGE) };
  }
}
