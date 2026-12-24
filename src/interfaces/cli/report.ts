import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { DEFAULT_PREDICT_UPCOMING_CONFIG } from '../../application/prediction/predict-upcoming';
import {
  RestitutedPrediction,
  restitutePredictions,
} from '../../application/prediction/restitute-predictions';
import { PrismaPublicationReader } from '../../infrastructure/persistence/prisma-publication-store';
import { resourceReport } from './resource-report';
import { requireDatabaseUrl } from './require-database-url';
import { tally } from '../../domain/shared/tally';

const USAGE = `Usage: report [--days 8] [--lookback-days 1] [--report <file.json>]
Restitution of published pre-match predictions (CLI only, no HTTP server). Every read rechecks
the lock with the database clock: probabilities are shown only while now < lockAt on the latest
schedule version (ACTIVE); EXPIRED, SUPERSEDED and WITHDRAWN rows are listed without them.
Also prints fixture coverage, pending identities and process resources.
Requires ENGINE_DATABASE_URL (loaded from .env). Read-only, no network call.`;

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const iso = (ms: number) =>
  new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

function line(r: RestitutedPrediction): string {
  const p = r.prediction;
  const probs =
    r.probabilities === null
      ? '-'
      : 'over25' in r.probabilities
        ? `1 ${pct(r.probabilities.homeWin)} N ${pct(r.probabilities.draw)} 2 ${pct(r.probabilities.awayWin)} | O2.5 ${pct(r.probabilities.over25)} | BTTS ${pct(r.probabilities.bttsYes)}`
        : `1 ${pct(r.probabilities.homeWin)} N ${pct(r.probabilities.draw)} 2 ${pct(r.probabilities.awayWin)}`;
  return [
    iso(p.latestSchedule.scheduledKickoffAt),
    p.competitionCode.padEnd(4),
    `${p.homeTeam} - ${p.awayTeam}`.padEnd(44),
    p.model.padEnd(7),
    r.status.padEnd(10),
    `lock ${iso(p.lockAt)}`,
    probs,
  ].join('  ');
}

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      days: { type: 'string', default: '8' },
      'lookback-days': { type: 'string', default: '1' },
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const windowDays = Number(values.days);
  const lookbackDays = Number(values['lookback-days']);
  if (!(windowDays > 0) || !(lookbackDays >= 0)) {
    throw new Error('--days must be > 0 and --lookback-days >= 0.');
  }
  requireDatabaseUrl();
  const prisma = new PrismaClient();
  try {
    const report = await restitutePredictions({
      reader: new PrismaPublicationReader(prisma),
      windowDays,
      lookbackDays,
      lockBeforeKickoffMinutes:
        DEFAULT_PREDICT_UPCOMING_CONFIG.policy.lockBeforeKickoffMinutes,
    });
    console.log(
      `Checked at ${new Date(report.checkedAt).toISOString()} (database clock)`,
    );
    console.log('Coverage (latest schedules kicking off in the window):');
    for (const c of report.coverage) {
      const published = report.predictions.filter(
        (p) =>
          p.prediction.competitionCode === c.competitionCode &&
          p.status === 'ACTIVE',
      ).length;
      console.log(
        `  ${c.competitionCode.padEnd(4)} upcoming ${c.upcoming}, confirmed ${c.confirmed}, active predictions ${published}`,
      );
    }
    console.log(
      `Pending identities ${JSON.stringify(report.pendingIdentities)}`,
    );
    const byStatus: Record<string, number> = {};
    for (const p of report.predictions) tally(byStatus, p.status);
    console.log(`Predictions ${JSON.stringify(byStatus)}`);
    for (const p of report.predictions) console.log(line(p));
    const resources = resourceReport(started);
    console.log(`Resources ${JSON.stringify(resources)}`);
    if (values.report) {
      writeFileSync(
        values.report,
        `${JSON.stringify({ ...report, resources }, null, 2)}\n`,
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
