import {
  canonicalJson,
  NUMBER_CONVENTION,
} from '../../domain/shared/canonical-json';
import { Hasher } from '../ports/hasher';
import { LeagueDataset } from '../ports/league-data-source';
import { ManifestRecord } from '../ports/prediction-store';

/** Fingerprint of exactly what was read: version entries and source artifacts per league. */
export function datasetFingerprint(
  datasets: readonly LeagueDataset[],
  hasher: Hasher,
): string {
  return hasher.sha256(
    canonicalJson(
      datasets.map((d) => ({
        competition: d.competitionCode,
        versions: d.versionEntries,
        artifacts: d.artifactSha256,
      })),
    ),
  );
}

/**
 * Single builder of content-addressed run manifests (backtests, comparisons, pre-match runs):
 * manifestSha256 = sha256(canonical {runKind, engineVersion, modelVersion, configSha256,
 * datasetSha256, numberConvention}). Same code, model, configuration and data give the same
 * manifest, which the store deduplicates.
 */
export function buildManifest(input: {
  readonly runKind: ManifestRecord['runKind'];
  readonly engineVersion: string;
  readonly modelVersion: string;
  readonly config: unknown;
  readonly datasets: readonly LeagueDataset[];
  readonly hasher: Hasher;
}): ManifestRecord {
  const body = {
    runKind: input.runKind,
    engineVersion: input.engineVersion,
    modelVersion: input.modelVersion,
    configSha256: input.hasher.sha256(canonicalJson(input.config)),
    datasetSha256: datasetFingerprint(input.datasets, input.hasher),
    numberConvention: NUMBER_CONVENTION,
  };
  return {
    ...body,
    manifestSha256: input.hasher.sha256(canonicalJson(body)),
    config: input.config,
    artifactIds: [
      ...new Set(input.datasets.flatMap((d) => d.artifactIds)),
    ].sort(),
  };
}
