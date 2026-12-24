import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import {
  DEFAULT_PREDICT_UPCOMING_CONFIG,
  predictUpcoming,
  PredictUpcomingReport,
} from '../../application/prediction/predict-upcoming';
import { requireFreshSync } from '../../application/prediction/require-fresh-sync';
import { predictContinentalUpcoming } from '../../application/prediction/predict-continental-upcoming';
import {
  PrismaBacktestDataSource,
  PrismaPredictionStore,
} from '../../infrastructure/persistence/prisma-backtest-store';
import { PrismaPublicationStore } from '../../infrastructure/persistence/prisma-publication-store';
import { PrismaSyncStatusReader } from '../../infrastructure/persistence/prisma-sync-status-reader';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import { cleanEngineVersion } from '../../infrastructure/version/git-engine-version';
import { resourceReport } from './resource-report';

const USAGE = `Usage: predict-upcoming [--report <file.json>]
Champion Poisson (half-life 365 days, nu = 0.01, N_eff >= 8) for confirmed fixtures of L1, LL,
PL, SA and BUN kicking off in the next 8 days, mode PRODUCTION, decision instant = database
clock. Then the continental model for UCL matches between two of these leagues, under its own
manifest; other UCL matches are skipped with a reason. Each prediction goes through the atomic pre-match publication; none is written at or
after lockAt. Refuses uncommitted or untracked files, and any latest sync that is not COMPLETED,
older than 26 hours or missing a default competition of the current season. Requires ENGINE_DATABASE_URL (loaded from .env). No network call.`;

function print(report: PredictUpcomingReport): void {
  console.log(
    `Manifest ${report.manifestSha256} (${report.runVersion}, ${report.modelVersion}, engine ${report.engineVersion})`,
  );
  console.log(
    `Decision T = ${new Date(report.decisionAt).toISOString()} (database clock), window to ${new Date(report.windowEndAt).toISOString()}`,
  );
  console.log(
    ['comp', 'inWindow', 'published', 'already', 'skipped'].join('  '),
  );
  for (const c of report.competitions) {
    console.log(
      [
        c.competitionCode.padEnd(4),
        String(c.inWindow).padEnd(8),
        String(c.published).padEnd(9),
        String(c.alreadyPublished).padEnd(7),
        JSON.stringify(c.skipped),
      ].join('  '),
    );
  }
}

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (!process.env.ENGINE_DATABASE_URL) {
    throw new Error('ENGINE_DATABASE_URL is required.');
  }
  const engineVersion = cleanEngineVersion(false);
  const prisma = new PrismaClient();
  try {
    await requireFreshSync(new PrismaSyncStatusReader(prisma));
    const deps = {
      source: new PrismaBacktestDataSource(prisma),
      predictions: new PrismaPredictionStore(prisma),
      publications: new PrismaPublicationStore(prisma),
      hasher: new Sha256Hasher(),
      engineVersion,
    };
    const report = await predictUpcoming({
      ...deps,
      config: DEFAULT_PREDICT_UPCOMING_CONFIG,
    });
    const continental = await predictContinentalUpcoming(deps);
    const resources = resourceReport(started);
    print(report);
    print(continental);
    console.log(`Resources ${JSON.stringify(resources)}`);
    if (values.report) {
      writeFileSync(
        values.report,
        `${JSON.stringify({ ...report, continental, resources }, null, 2)}\n`,
      );
      console.log(`JSON report written to ${values.report}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
