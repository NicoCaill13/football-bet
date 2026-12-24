import { createHash } from 'node:crypto';
import {
  canonicalJson,
  NUMBER_CONVENTION,
} from '../../domain/shared/canonical-json';
import { Hasher } from '../ports/hasher';
import { LeagueDataset } from '../ports/league-data-source';
import { buildManifest, datasetFingerprint } from './manifest-builder';

const hasher: Hasher = {
  sha256: (s: string) => createHash('sha256').update(s).digest('hex'),
};
const dataset = (code: string, artifacts: string[]): LeagueDataset => ({
  competitionCode: code,
  records: [],
  versionEntries: [`m-${code}|s|-|e`],
  artifactIds: artifacts,
  artifactSha256: artifacts.map((a) => `sha-${a}`),
});
const datasets = [dataset('L1', ['b', 'a']), dataset('PL', ['a', 'c'])];
const config = { model: 'POISSON', nu: 0.01 };

describe('buildManifest', () => {
  it('keeps the Lot 2/3 manifest formula, so official manifests stay reproducible', () => {
    // Inline copy of the formula previously duplicated in the backtest and the comparison.
    const datasetSha256 = hasher.sha256(
      canonicalJson(
        datasets.map((d) => ({
          competition: d.competitionCode,
          versions: d.versionEntries,
          artifacts: d.artifactSha256,
        })),
      ),
    );
    const body = {
      runKind: 'BACKTEST',
      engineVersion: 'abc',
      modelVersion: 'poisson-independent-v1',
      configSha256: hasher.sha256(canonicalJson(config)),
      datasetSha256,
      numberConvention: NUMBER_CONVENTION,
    };
    const m = buildManifest({
      runKind: 'BACKTEST',
      engineVersion: 'abc',
      modelVersion: 'poisson-independent-v1',
      config,
      datasets,
      hasher,
    });
    expect(m.manifestSha256).toBe(hasher.sha256(canonicalJson(body)));
    expect(m.datasetSha256).toBe(datasetFingerprint(datasets, hasher));
    expect(m.artifactIds).toEqual(['a', 'b', 'c']);
    expect(m.config).toBe(config);
  });

  it('separates run kinds and data versions', () => {
    const base = {
      engineVersion: 'abc',
      modelVersion: 'm',
      config,
      datasets,
      hasher,
    };
    const backtest = buildManifest({ ...base, runKind: 'BACKTEST' });
    const preMatch = buildManifest({ ...base, runKind: 'PRE_MATCH' });
    const newer = buildManifest({
      ...base,
      runKind: 'PRE_MATCH',
      datasets: [dataset('L1', ['b', 'a', 'd'])],
    });
    expect(
      new Set([backtest, preMatch, newer].map((m) => m.manifestSha256)).size,
    ).toBe(3);
  });
});
