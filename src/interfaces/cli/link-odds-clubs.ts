import { parseArgs } from 'node:util';
import { API_FOOTBALL_CLUB_LINKS } from '../../application/fixtures/api-football-club-links';
import { API_FOOTBALL_SEED } from '../../application/fixtures/api-football-reference';
import { linkClubs } from '../../infrastructure/persistence/link-clubs';
import { runCli, withPrisma } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const SEASON = '2026-2027';
const USAGE = `Usage: link-odds-clubs [--apply]
Links the clubs of the five championships of ${SEASON} to API-Football, from the reviewed list of
the code. Without --apply: shows what would be written. All or nothing, never scheduled. No club is
created, no existing link is changed.
Requires ENGINE_DATABASE_URL (loaded from .env).`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const report = await linkClubs(prisma, {
      provider: API_FOOTBALL_SEED.provider,
      seasonLabel: SEASON,
      links: API_FOOTBALL_CLUB_LINKS,
      note: 'Reviewed list of the code, for the odds (#82)',
      apply: values.apply,
    });
    for (const line of report.toLink) process.stdout.write(`${line}\n`);
    process.stdout.write(
      `Already linked ${report.alreadyLinked}, ${values.apply && report.problems.length === 0 ? 'linked' : 'to link'} ${report.toLink.length}.\n`,
    );
    if (report.problems.length > 0)
      throw new Error(`Nothing written:\n${report.problems.join('\n')}`);
  });
}

runCli(main);
