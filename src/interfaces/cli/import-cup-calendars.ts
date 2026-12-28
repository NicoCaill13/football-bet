import { parseArgs } from 'node:util';
import { API_FOOTBALL } from '../../application/fixtures/api-football-reference';
import { CALENDAR_COMPETITIONS } from '../../application/fixtures/calendar-reference';
import { Instant, MS_PER_DAY } from '../../domain/shared/instant';
import {
  ApiFootballClient,
  FREE_PLAN_MIN_INTERVAL_MS,
} from '../../infrastructure/api-football/api-client';
import { readApiFootballKey } from '../../infrastructure/api-football/api-key';
import {
  API_FOOTBALL_CALENDAR_VERSION,
  fetchCalendar,
} from '../../infrastructure/api-football/calendar-source';
import { databaseNow } from '../../infrastructure/persistence/database-now';
import { PrismaCalendarStore } from '../../infrastructure/persistence/prisma-calendar-store';
import { positiveInteger, runCli, withPrisma } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const CODES = CALENDAR_COMPETITIONS.map((c) => c.code);
const USAGE = `Usage: import-cup-calendars --seasons 2023,2024 [--competitions FA_CUP,UEL] [--max-calls 90]
On request only, never scheduled. Stores the DATES of the cup and European matches played by the
linked clubs, for rest and match density. No score, no match, no forecast.
One call per competition and season. Import the league season first (import-api-football), so that
every club is linked: otherwise the calendar is refused, never stored with a gap.
Competitions (all by default): ${CODES.join(', ')}.
Requires ENGINE_DATABASE_URL and API_FOOTBALL_KEY (loaded from .env).`;

const list = (value: string): string[] => [
  ...new Set(
    value
      .split(',')
      .map((v) => v.trim())
      .filter((v) => v !== ''),
  ),
];

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      competitions: { type: 'string' },
      seasons: { type: 'string', default: '' },
      'max-calls': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const seasons = list(values.seasons).map((s) => {
    if (!/^20\d\d$/.test(s)) throw new Error(`Invalid season "${s}".`);
    return Number(s);
  });
  if (seasons.length === 0) throw new Error('Give --seasons.');
  const codes = values.competitions ? list(values.competitions) : CODES;
  const competitions = codes.map((code) => {
    const found = CALENDAR_COMPETITIONS.find((c) => c.code === code);
    if (!found) throw new Error(`Unknown competition "${code}".`);
    return found;
  });
  const client = new ApiFootballClient({
    apiKey: readApiFootballKey(),
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    minIntervalMs: FREE_PLAN_MIN_INTERVAL_MS,
    maxCalls: positiveInteger('--max-calls', values['max-calls'], 90),
  });
  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const store = new PrismaCalendarStore(prisma);
    const failed: string[] = [];
    for (const season of seasons)
      for (const c of competitions) {
        const label = `${c.code} ${season}`;
        const fail = (reason: string) => {
          failed.push(label);
          process.stdout.write(`${label}: NOT STORED, ${reason}\n`);
        };
        try {
          // Taken before the request: a match finished later is not in the answer.
          const collectedAt = await databaseNow(prisma);
          const file = await fetchCalendar(client, c.providerId, season);
          if (file.fixtures.length === 0) {
            fail('no played match in the answer');
            continue;
          }
          const outcome = await store.store({
            providerCode: API_FOOTBALL,
            toolVersion: API_FOOTBALL_CALENDAR_VERSION,
            leagues: c.leagues,
            collectedAt,
            // A match of the last day may still be in play or not updated.
            completeBefore: (collectedAt - MS_PER_DAY) as Instant,
            file,
          });
          if (outcome.ok)
            process.stdout.write(
              `${label}: played ${file.fixtures.length}, linked clubs ${outcome.followedTeams}, entries added ${outcome.entriesAdded}\n`,
            );
          else
            fail(
              outcome.unlinkedClubs
                ? `clubs not linked: ${outcome.unlinkedClubs.join(', ')}`
                : `league season missing (${c.leagues.join(', ')})`,
            );
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      }
    process.stdout.write(`Calls: ${client.calls}.\n`);
    if (failed.length > 0)
      throw new Error(`Incomplete import: ${failed.join(', ')}.`);
  });
}

runCli(main);
