import { parseArgs } from 'node:util';
import { API_FOOTBALL } from '../../application/fixtures/api-football-reference';
import { collectOdds, OddsOutcome } from '../../application/odds/collect-odds';
import {
  ApiFootballClient,
  FREE_PLAN_MIN_INTERVAL_MS,
} from '../../infrastructure/api-football/api-client';
import { readApiFootballKey } from '../../infrastructure/api-football/api-key';
import {
  API_FOOTBALL_ODDS_VERSION,
  ApiFootballOddsSource,
} from '../../infrastructure/api-football/odds-source';
import { databaseNow } from '../../infrastructure/persistence/database-now';
import { PrismaPreMatchOddsStore } from '../../infrastructure/persistence/prisma-pre-match-odds-store';
import { positiveInteger, runCli, withPrisma } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const USAGE = `Usage: collect-odds [--max-calls 60]
Observation only: no model, forecast or decision reads these odds. One reading of the Pinnacle and
Bet365 pre-match odds (1X2, over/under 2.5, BTTS) for the L1, LL, PL, SA and BUN matches of today
and tomorrow (UTC) still before their lock. One call per day read, then one per match.
Exit code 1 when a match could not be read because of a refused call, the call budget, an
unreadable answer or a club without a link (link-odds-clubs).
Requires ENGINE_DATABASE_URL and API_FOOTBALL_KEY (loaded from .env).`;

/** Something to fix. The other causes are normal: they are printed, not raised. */
const FAILURES: readonly OddsOutcome['kind'][] = [
  'NOT_READ',
  'CLUB_NOT_LINKED',
  'UNREADABLE',
  'UPDATE_IN_FUTURE',
];

function describe(o: OddsOutcome): string {
  if (!('quotes' in o)) return `${o.kind}${o.detail ? `, ${o.detail}` : ''}`;
  const ageMinutes = Math.floor((o.collectedAt - o.sourceUpdatedAt) / 60_000);
  const age = `${Math.floor(ageMinutes / 60)} h ${ageMinutes % 60} min`;
  const missing = o.missing.length ? `, missing ${o.missing.join(', ')}` : '';
  return `${o.kind}, markets ${o.quotes.length}, provider update ${age} old${missing}`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'max-calls': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const client = new ApiFootballClient({
    apiKey: readApiFootballKey(),
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    minIntervalMs: FREE_PLAN_MIN_INTERVAL_MS,
    maxCalls: positiveInteger('--max-calls', values['max-calls'], 60),
  });
  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const run = await collectOdds({
      source: new ApiFootballOddsSource(client),
      store: new PrismaPreMatchOddsStore(prisma),
      now: () => databaseNow(prisma),
      providerCode: API_FOOTBALL,
      toolVersion: API_FOOTBALL_ODDS_VERSION,
    });
    const coverage = new Map<string, number>();
    const add = (key: string) =>
      coverage.set(key, (coverage.get(key) ?? 0) + 1);
    for (const { target, outcome } of run.results) {
      const code = target.competitionCode;
      process.stdout.write(`${code} ${target.label}: ${describe(outcome)}\n`);
      add(`${code} matches`);
      if ('quotes' in outcome)
        for (const q of outcome.quotes)
          add(`${code} ${q.operator} ${q.market}`);
    }
    for (const [key, count] of [...coverage].sort())
      process.stdout.write(`Coverage ${key}: ${count}\n`);
    process.stdout.write(
      `Matches ${run.results.length}, calls ${client.calls}.\n`,
    );
    const failed = run.results.filter((r) => FAILURES.includes(r.outcome.kind));
    if (failed.length > 0)
      throw new Error(
        `Odds not read for ${failed.length} match(es)${run.stoppedBy ? `: ${run.stoppedBy}` : '.'}`,
      );
  });
}

runCli(main);
