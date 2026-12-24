import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { syncFixtures } from '../../application/fixtures/sync-fixtures';
import { SystemClock } from '../../infrastructure/clock/system-clock';
import {
  ALLOWED_COMPETITION_CODES,
  FootballDataOrgClient,
  FREE_TIER_MIN_INTERVAL_MS,
} from '../../infrastructure/football-data-org/api-client';
import { readFootballDataOrgApiKey } from '../../infrastructure/football-data-org/api-key';
import { FootballDataOrgFixtureSource } from '../../infrastructure/football-data-org/fixture-source';
import { PrismaHistoryStore } from '../../infrastructure/persistence/prisma-history-store';
import { resourceReport } from './resource-report';
import { requireDatabaseUrl } from './require-database-url';
import { tally } from '../../domain/shared/tally';

const USAGE = `Usage: sync-fixtures [--competitions FL1,PD,PL,SA,BL1,CL,PPL,DED] [--seasons 2026] [--report <file.json>]
Pre-match calendars and finished results from football-data.org (free tier, no live endpoint).
Requires ENGINE_DATABASE_URL and FOOTBALL_DATA_ORG_API_KEY (loaded from .env).
Default season: the season containing today (July to June).
Every target is processed and valid ones are kept; the exit code is 1 and the collection FAILED
as soon as one target is incomplete (HTTP error, unreadable payload, unknown stage...).`;

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      competitions: {
        type: 'string',
        default: ALLOWED_COMPETITION_CODES.join(','),
      },
      seasons: { type: 'string' },
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  requireDatabaseUrl();
  const clock = new SystemClock();
  const today = new Date(clock.now());
  const currentSeason =
    today.getUTCMonth() >= 6
      ? today.getUTCFullYear()
      : today.getUTCFullYear() - 1;
  const seasons = (values.seasons ?? String(currentSeason))
    .split(',')
    .map((s) => Number(s.trim()));
  if (seasons.some((s) => !Number.isInteger(s) || s < 2000)) {
    throw new Error('--seasons expects start years, e.g. 2025,2026.');
  }
  const competitions = values.competitions.split(',').map((c) => c.trim());
  const client = new FootballDataOrgClient({
    apiKey: readFootballDataOrgApiKey(),
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    minIntervalMs: FREE_TIER_MIN_INTERVAL_MS,
  });
  const prisma = new PrismaClient();
  try {
    const report = await syncFixtures({
      source: new FootballDataOrgFixtureSource(client),
      store: new PrismaHistoryStore(prisma),
      clock,
      targets: competitions.flatMap((code) =>
        seasons.map((seasonStartYear) => ({
          providerCompetitionCode: code,
          seasonStartYear,
        })),
      ),
    });
    const out = (s: string) => process.stdout.write(`${s}\n`);
    out(`Collection ${report.collectionId} | ${report.toolVersion}`);
    out(
      'request                                            http comp season    obs  new  sched res  queued cand skip kickoffΔ corr anomalies',
    );
    for (const b of report.batches) {
      const codes: Record<string, number> = {};
      for (const a of b.anomalies) tally(codes, a.code);
      out(
        [
          b.requestPath.split('?')[0].padEnd(50),
          String(b.httpStatus ?? '-').padEnd(4),
          (b.competitionCode ?? '-').padEnd(4),
          (b.season ?? '-').padEnd(9),
          String(b.observations).padStart(4),
          String(b.matchesCreated).padStart(4),
          String(b.scheduleVersions).padStart(5),
          String(b.resultVersions).padStart(4),
          String(b.queuedTeams).padStart(6),
          String(b.teamCandidatesProposed).padStart(4),
          String(b.skippedUnresolvedTeams).padStart(4),
          String(b.kickoffChanges).padStart(8),
          String(b.resultCorrections).padStart(4),
          JSON.stringify(codes),
        ].join(' '),
      );
    }
    const resources = resourceReport(started);
    out(`Resources ${JSON.stringify(resources)}`);
    if (values.report) {
      writeFileSync(
        values.report,
        `${JSON.stringify({ ...report, resources }, null, 2)}\n`,
      );
      out(`JSON report written to ${values.report}`);
    }
    if (report.status === 'FAILED') {
      const failed = report.batches
        .filter((b) => b.failure !== null)
        .map(
          (b) =>
            `${b.target.providerCompetitionCode}/${b.target.seasonStartYear} (${b.failure})`,
        );
      throw new Error(`Incomplete sync: ${failed.join(', ')}.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
