import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import {
  DEFAULT_POISSON_BACKTEST_CONFIG,
  PoissonBacktestReport,
  runPoissonBacktest,
} from '../../application/backtest/run-poisson-backtest';
import { MetricSummary } from '../../domain/model/metrics';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import {
  PrismaBacktestDataSource,
  PrismaPredictionStore,
} from '../../infrastructure/persistence/prisma-backtest-store';
import { gitEngineVersion } from '../../infrastructure/version/git-engine-version';
import { requireDatabaseUrl } from './require-database-url';

const fmt = (v: number | null, digits = 4) =>
  v === null ? 'null' : v.toFixed(digits);
const metric = (m: MetricSummary) => `${fmt(m.logLoss)}/${fmt(m.brier)}`;

function printReport(r: PoissonBacktestReport): void {
  console.log(`Manifest ${r.manifestSha256} (id ${r.manifestId})`);
  console.log(`Engine ${r.engineVersion} | model ${r.modelVersion}`);
  console.log(`Config ${r.configSha256} | dataset ${r.datasetSha256}`);
  console.log(
    `Persisted predictions: +${r.persisted.inserted}, already stored ${r.persisted.existing}`,
  );
  console.log('CLV: null (odds are not timestamped)');
  console.log('');
  console.log(
    'perimeter            comp horizon  n      fits 1X2 LL/Brier    O/U2.5 LL/Brier  BTTS LL/Brier    fitFail skipped',
  );
  for (const l of r.leagues) {
    for (const h of l.horizons) {
      const label = `${h.horizonMinutes}${h.principal ? '*' : ''}`;
      console.log(
        [
          l.perimeter.padEnd(20),
          l.competitionCode.padEnd(4),
          label.padEnd(8),
          String(h.predictions).padEnd(6),
          String(h.fits).padEnd(4),
          metric(h.matchResult).padEnd(16),
          metric(h.overUnder25).padEnd(16),
          metric(h.btts).padEnd(16),
          JSON.stringify(h.fitFailures).padEnd(7),
          JSON.stringify(h.skipped),
        ].join(' '),
      );
    }
  }
  console.log('');
  console.log(
    '* principal horizon (minutes before kickoff). STRICT = OBSERVED data only.',
  );
  console.log(
    'ESTIMATED_SIMULATION relies on estimated availability (kickoff + 150 min, schedule',
  );
  console.log(
    'kickoff - 7 days) and the Europe/London kickoff-time assumption.',
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { report: { type: 'string' } } });
  requireDatabaseUrl();
  const prisma = new PrismaClient();
  try {
    const report = await runPoissonBacktest({
      source: new PrismaBacktestDataSource(prisma),
      store: new PrismaPredictionStore(prisma),
      hasher: new Sha256Hasher(),
      engineVersion: gitEngineVersion(),
      config: DEFAULT_POISSON_BACKTEST_CONFIG,
    });
    printReport(report);
    if (values.report) {
      writeFileSync(values.report, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`JSON report written to ${values.report}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
