import { parseArgs } from 'node:util';
import {
  DEFAULT_PREDICT_UPCOMING_CONFIG,
  predictUpcoming,
} from '../../application/prediction/predict-upcoming';
import { PredictUpcomingReport } from '../../application/prediction/publish-leagues';
import {
  predictConsensusUpcoming,
  runInObservation,
} from '../../application/prediction/predict-consensus-upcoming';
import { requireFreshSync } from '../../application/prediction/require-fresh-sync';
import { predictContinentalUpcoming } from '../../application/prediction/predict-continental-upcoming';
import {
  PrismaLeagueDataSource,
  PrismaPredictionStore,
} from '../../infrastructure/persistence/prisma-backtest-store';
import { PrismaPublicationStore } from '../../infrastructure/persistence/prisma-publication-store';
import { PrismaSyncStatusReader } from '../../infrastructure/persistence/prisma-sync-status-reader';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import { cleanEngineVersion } from '../../infrastructure/version/git-engine-version';
import { resourceReport } from './resource-report';
import { runCli, withPrisma, writeJsonReport } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const USAGE = `Usage: predict-upcoming [--report <file.json>]
Champion Poisson (half-life 365 days, nu = 0.01, N_eff >= 8) for confirmed fixtures of L1, LL,
PL, SA and BUN kicking off in the next 8 days, mode PRODUCTION, decision instant = database
clock. Then the continental model for UCL matches between two of these leagues, under its own
manifest; other UCL matches are skipped with a reason. Last, CONSENSUS_INDEPENDENT for the five
leagues (Poisson, Dixon-Coles and Elo, frozen settings, no odds), in observation: Poisson stays the
reference, and a consensus failure is a warning with exit code 0. It was evaluated up to 24 hours
before kickoff, not 8 days. Each prediction goes through the atomic pre-match publication; none is
written at or after lockAt. Refuses uncommitted or untracked files, and any latest sync that is not
COMPLETED, older than 26 hours or missing a default competition of the current season. Requires
ENGINE_DATABASE_URL (loaded from .env). No network call.`;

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
  requireDatabaseUrl();
  const engineVersion = cleanEngineVersion(false);
  await withPrisma(async (prisma) => {
    await requireFreshSync(new PrismaSyncStatusReader(prisma));
    const deps = {
      source: new PrismaLeagueDataSource(prisma),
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
    print(report);
    print(continental);
    // Last, once the reference predictions are written: its failure must not touch them.
    const consensus = await runInObservation(() =>
      predictConsensusUpcoming(deps),
    );
    if (consensus.status === 'COMPLETED') print(consensus);
    else
      process.stderr.write(
        `WARNING: CONSENSUS_INDEPENDENT (observation) FAILED, Poisson and UCL predictions are not affected: ${consensus.cause}\n`,
      );
    const resources = resourceReport(started);
    console.log(`Resources ${JSON.stringify(resources)}`);
    writeJsonReport(values.report, {
      ...report,
      continental,
      CONSENSUS_INDEPENDENT: consensus,
      resources,
    });
  });
}

runCli(main);
