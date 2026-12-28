import { parseArgs } from 'node:util';
import { API_FOOTBALL } from '../../application/fixtures/api-football-reference';
import { tally } from '../../domain/shared/tally';
import { DetailsArchive } from '../../infrastructure/api-football/details-archive';
import { API_FOOTBALL_DETAILS_VERSION } from '../../infrastructure/api-football/details-mapper';
import { PrismaMatchDetailsStore } from '../../infrastructure/persistence/prisma-match-details-store';
import { runCli, withPrisma } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const USAGE = `Usage: store-match-details --details-dir <folder>
Stores the team xG and first red cards of the details archived by import-api-football. Reads local
files only, no network call. A missing value is reported, never replaced by zero. Rows are only
added: run again at will. No model reads them yet.
Requires ENGINE_DATABASE_URL (loaded from .env).`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'details-dir': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (!values['details-dir']) throw new Error('Give --details-dir.');
  const archive = new DetailsArchive(values['details-dir']);
  const seasons = await archive.seasons();
  if (seasons.length === 0) throw new Error('No archived details there.');
  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const store = new PrismaMatchDetailsStore(prisma);
    for (const season of seasons) {
      const files = await archive.read(season);
      const outcomes = await store.store({
        providerCode: API_FOOTBALL,
        toolVersion: API_FOOTBALL_DETAILS_VERSION,
        files,
      });
      const counts: Record<string, number> = {};
      for (const o of outcomes) tally(counts, o);
      const gaps: Record<string, number> = {};
      for (const f of files) for (const g of f.details.gaps) tally(gaps, g);
      const withXg = files.filter((f) => f.details.expectedGoals).length;
      const withCards = files.filter((f) => f.details.dismissals).length;
      process.stdout.write(
        `${season}: files ${files.length}, team xG ${withXg}, red cards known ${withCards}, ${JSON.stringify(counts)}, missing ${JSON.stringify(gaps)}\n`,
      );
    }
  });
}

runCli(main);
