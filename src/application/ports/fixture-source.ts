import {
  FixtureAnomaly,
  FixtureObservation,
} from '../../domain/fixtures/fixture-observation';

/** One provider response for a competition season: raw bytes identity plus mapped content. */
export interface FixtureBatch {
  /** Provider path of the request, e.g. "/v4/competitions/FL1/matches?season=2026&status=...". */
  readonly requestPath: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly mediaType: string;
  readonly httpStatus: number;
  readonly season: {
    readonly startYear: number;
    readonly startDate: string;
    readonly endDate: string;
  } | null;
  readonly observations: readonly FixtureObservation[];
  readonly anomalies: readonly FixtureAnomaly[];
}

/** Pre-match calendar source (no live endpoint, no polling loop). */
export interface FixtureSource {
  readonly providerCode: string;
  readonly toolVersion: string;
  fetchSeason(
    providerCompetitionCode: string,
    seasonStartYear: number,
  ): Promise<FixtureBatch>;
}
