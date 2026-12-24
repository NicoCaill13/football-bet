import { createHash } from 'node:crypto';
import { LeagueMatchRecord } from '../../domain/model/information-set';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { Hasher } from '../ports/hasher';
import { LeagueDataSource, LeagueDataset } from '../ports/league-data-source';
import {
  ManifestRecord,
  PredictionRecord,
  PredictionStore,
} from '../ports/prediction-store';
import {
  DEFAULT_POISSON_BACKTEST_CONFIG,
  runPoissonBacktest,
} from './run-poisson-backtest';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2020, 7, 1, 15, 0);
const at = (ms: number): Instant => instantFromEpochMs(ms);

/** Synthetic league: 6 teams, double round robin over 10 weekly rounds, exact kickoff times. */
function syntheticLeague(): LeagueMatchRecord[] {
  const teams = ['t1', 't2', 't3', 't4', 't5', 't6'];
  const records: LeagueMatchRecord[] = [];
  let k = 0;
  for (let round = 0; round < 10; round += 1) {
    for (let i = 0; i < 3; i += 1) {
      const home = teams[(round + i) % 6];
      const away = teams[(round + 5 - i) % 6];
      const kickoff = T0 + round * 7 * DAY + i * 2 * HOUR;
      const homeGoals = (k * 7) % 4;
      const awayGoals = (k * 5) % 3;
      k += 1;
      records.push({
        matchId: `m${String(k).padStart(3, '0')}`,
        seasonLabel: '2020-2021',
        homeTeamId: home,
        awayTeamId: away,
        schedule: {
          versionId: `s${k}`,
          scheduledKickoffAt: at(kickoff),
          kickoffPrecision: 'EXACT_TIME',
          isNeutralVenue: false,
          status: 'SCHEDULED',
          isConfirmed: true,
          collectedAt: at(Date.UTC(2026, 11, 22)),
          availableAt: at(kickoff - 7 * DAY),
          availabilityQuality: 'ESTIMATED',
        },
        result: {
          homeGoals,
          awayGoals,
          collectedAt: at(Date.UTC(2026, 11, 22)),
          availableAt: at(kickoff + 150 * 60_000),
          availabilityQuality: 'ESTIMATED',
        },
        eligibleForGoalModel: true,
        eligibleForRating: true,
        eligibleForEvaluation: true,
      });
    }
  }
  return records;
}

class FakeSource implements LeagueDataSource {
  constructor(private readonly records: LeagueMatchRecord[]) {}
  async loadLeague(competitionCode: string): Promise<LeagueDataset> {
    return {
      competitionCode,
      records: this.records,
      versionEntries: this.records
        .map((r) => `${r.matchId}|${r.schedule.versionId}`)
        .sort(),
      artifactIds: ['artifact-1'],
      artifactSha256: ['a'.repeat(64)],
    };
  }
}

class MemoryStore implements PredictionStore {
  manifests = new Map<string, ManifestRecord>();
  predictions = new Map<string, PredictionRecord>();
  async saveManifest(m: ManifestRecord): Promise<string> {
    if (!this.manifests.has(m.manifestSha256))
      this.manifests.set(m.manifestSha256, m);
    return `id-${m.manifestSha256.slice(0, 8)}`;
  }
  async savePredictions(manifestId: string, ps: readonly PredictionRecord[]) {
    let inserted = 0;
    for (const p of ps) {
      const key = `${manifestId}|${p.matchId}|${p.scopeKey}|${p.decisionAt}`;
      if (!this.predictions.has(key)) {
        this.predictions.set(key, p);
        inserted += 1;
      }
    }
    return { inserted, existing: ps.length - inserted };
  }
}

const hasher: Hasher = {
  sha256: (t) => createHash('sha256').update(t, 'utf8').digest('hex'),
};

const config = { ...DEFAULT_POISSON_BACKTEST_CONFIG, competitions: ['L1'] };

describe('runPoissonBacktest', () => {
  it('is reproducible: identical inputs give the same manifest and predictions', async () => {
    const records = syntheticLeague();
    const a = new MemoryStore();
    const b = new MemoryStore();
    const ra = await runPoissonBacktest({
      source: new FakeSource(records),
      store: a,
      hasher,
      engineVersion: 'abc',
      config,
    });
    const rb = await runPoissonBacktest({
      source: new FakeSource([...records].reverse()),
      store: b,
      hasher,
      engineVersion: 'abc',
      config,
    });
    expect(rb.manifestSha256).toBe(ra.manifestSha256);
    expect(rb.configSha256).toBe(ra.configSha256);
    expect([...b.predictions.entries()].sort()).toEqual(
      [...a.predictions.entries()].sort(),
    );
  });

  it('changes the manifest when the engine version or configuration changes', async () => {
    const records = syntheticLeague();
    const base = await runPoissonBacktest({
      source: new FakeSource(records),
      store: new MemoryStore(),
      hasher,
      engineVersion: 'abc',
      config,
    });
    const otherEngine = await runPoissonBacktest({
      source: new FakeSource(records),
      store: new MemoryStore(),
      hasher,
      engineVersion: 'def',
      config,
    });
    const otherNu = await runPoissonBacktest({
      source: new FakeSource(records),
      store: new MemoryStore(),
      hasher,
      engineVersion: 'abc',
      config: { ...config, nu: 0.02 },
    });
    expect(otherEngine.manifestSha256).not.toBe(base.manifestSha256);
    expect(otherNu.configSha256).not.toBe(base.configSha256);
    expect(otherNu.manifestSha256).not.toBe(base.manifestSha256);
  });

  it('is idempotent on rerun', async () => {
    const store = new MemoryStore();
    const source = new FakeSource(syntheticLeague());
    const first = await runPoissonBacktest({
      source,
      store,
      hasher,
      engineVersion: 'abc',
      config,
    });
    const second = await runPoissonBacktest({
      source,
      store,
      hasher,
      engineVersion: 'abc',
      config,
    });
    expect(first.persisted.inserted).toBeGreaterThan(0);
    expect(second.persisted).toEqual({
      inserted: 0,
      existing: first.persisted.inserted,
    });
  });

  it('keeps the strict perimeter empty when every input is ESTIMATED', async () => {
    const report = await runPoissonBacktest({
      source: new FakeSource(syntheticLeague()),
      store: new MemoryStore(),
      hasher,
      engineVersion: 'abc',
      config,
    });
    const strict = report.leagues.filter((l) => l.perimeter === 'STRICT');
    const estimated = report.leagues.filter(
      (l) => l.perimeter === 'ESTIMATED_SIMULATION',
    );
    for (const h of strict.flatMap((l) => l.horizons)) {
      expect(h.predictions).toBe(0);
      expect(h.matchResult.logLoss).toBeNull();
      expect(h.btts.brier).toBeNull();
    }
    expect(
      estimated.flatMap((l) => l.horizons).every((h) => h.predictions > 0),
    ).toBe(true);
    expect(report.clv).toBeNull();
  });

  it('separates perimeters and horizons in scope keys and never predicts at or after lockAt', async () => {
    const store = new MemoryStore();
    await runPoissonBacktest({
      source: new FakeSource(syntheticLeague()),
      store,
      hasher,
      engineVersion: 'abc',
      config,
    });
    const scopes = new Set(
      [...store.predictions.values()].map((p) => p.scopeKey),
    );
    expect([...scopes].sort()).toEqual([
      'competition=L1;horizon=H-10min;perimeter=ESTIMATED_SIMULATION',
      'competition=L1;horizon=H-1h;perimeter=ESTIMATED_SIMULATION',
      'competition=L1;horizon=H-24h;perimeter=ESTIMATED_SIMULATION',
    ]);
    for (const p of store.predictions.values()) {
      expect(p.decisionAt).toBeLessThan(p.lockAt);
    }
  });
});
