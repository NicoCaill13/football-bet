import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { buildCoverageReport } from '../../application/history/coverage-report';
import { importHistory } from '../../application/history/import-history';
import { SystemClock } from '../../infrastructure/clock/system-clock';
import { LocalFootballDataCoUkSource } from '../../infrastructure/football-data-co-uk/local-history-source';
import { PrismaHistoryStore } from '../../infrastructure/persistence/prisma-history-store';
import { formatCoverage, formatImportSummary } from './history-report-format';

const USAGE = `Usage:
  import-history --source <dir> [--report <file.json>]   import local football-data.co.uk CSV files
  import-history --coverage-only [--report <file.json>]  print the coverage report only
Requires ENGINE_DATABASE_URL. Never downloads anything.`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      report: { type: 'string' },
      'coverage-only': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || (!values.source && !values['coverage-only'])) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  if (!process.env.ENGINE_DATABASE_URL) {
    throw new Error('ENGINE_DATABASE_URL is required.');
  }
  const prisma = new PrismaClient();
  try {
    const clock = new SystemClock();
    const store = new PrismaHistoryStore(prisma);
    const importReport = values.source
      ? await importHistory({
          source: new LocalFootballDataCoUkSource(resolve(values.source)),
          store,
          clock,
        })
      : null;
    if (importReport)
      process.stdout.write(`${formatImportSummary(importReport)}\n\n`);
    const now = new Date(clock.now());
    const coverage = await buildCoverageReport(store, {
      year: now.getUTCFullYear(),
      month: now.getUTCMonth() + 1,
      day: now.getUTCDate(),
    });
    process.stdout.write(`${formatCoverage(coverage)}\n`);
    if (values.report) {
      await writeFile(
        resolve(values.report),
        `${JSON.stringify({ import: importReport, coverage }, null, 2)}\n`,
      );
      process.stdout.write(`\nJSON report written to ${values.report}\n`);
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
