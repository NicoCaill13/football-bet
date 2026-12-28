import { parseArgs } from 'node:util';
import {
  API_FOOTBALL_SEED,
  apiFootballLeague,
} from '../../application/fixtures/api-football-reference';
import { syncFixtures } from '../../application/fixtures/sync-fixtures';
import { tally } from '../../domain/shared/tally';
import {
  ApiFootballClient,
  FREE_PLAN_MIN_INTERVAL_MS,
  MAX_GROUPED_FIXTURES,
} from '../../infrastructure/api-football/api-client';
import { readApiFootballKey } from '../../infrastructure/api-football/api-key';
import { DetailsArchive } from '../../infrastructure/api-football/details-archive';
import { ApiFootballFixtureSource } from '../../infrastructure/api-football/fixture-source';
import { databaseNow } from '../../infrastructure/persistence/database-now';
import { PrismaHistoryStore } from '../../infrastructure/persistence/prisma-history-store';
import { runCli, withPrisma, writeJsonReport } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const USAGE = `Usage: import-api-football --competitions PPL,DED --seasons 2023,2024 [--dry-run]
       [--details-dir <folder>] [--group 1] [--max-calls 90] [--report <file.json>]
On request only, never scheduled. Imports FINISHED matches of past seasons from API-Football.
A match already stored is linked and compared, never changed; a different result is reported.
Matches are created for context leagues only, with an ESTIMATED availability.
--details-dir  also archives the raw details (statistics, events, line-ups) of each match, one
               file per match, outside the repository. store-match-details reads them afterwards.
--group        matches per details request: 1 on the free plan, up to ${MAX_GROUPED_FIXTURES} on a paid plan.
--max-calls    HTTP calls allowed in this run, retries included. Run again to resume.
--dry-run      one call per season to count the details calls left; writes nothing.
Requires ENGINE_DATABASE_URL (except --dry-run) and API_FOOTBALL_KEY (loaded from .env).`;

const list = (value: string): string[] =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');

function integer(name: string, value: string, min: number, max: number) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`--${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      competitions: { type: 'string', default: '' },
      seasons: { type: 'string', default: '' },
      'details-dir': { type: 'string' },
      group: { type: 'string', default: '1' },
      'max-calls': { type: 'string', default: '90' },
      'dry-run': { type: 'boolean', default: false },
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const seasons = list(values.seasons).map((s) =>
    integer('seasons', s, 2000, 2100),
  );
  const codes = list(values.competitions);
  if (codes.length === 0 || seasons.length === 0)
    throw new Error('Give --competitions and --seasons.');
  const group = integer('group', values.group, 1, MAX_GROUPED_FIXTURES);
  const targets = codes.flatMap((code) => {
    const league = apiFootballLeague(code);
    return seasons.map((season) => ({ code, league, season }));
  });
  const archive =
    values['details-dir'] === undefined
      ? null
      : new DetailsArchive(values['details-dir']);
  const client = new ApiFootballClient({
    apiKey: readApiFootballKey(),
    fetch: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    minIntervalMs: FREE_PLAN_MIN_INTERVAL_MS,
    maxCalls: integer('max-calls', values['max-calls'], 1, 7_500),
  });
  const source = new ApiFootballFixtureSource(client);
  const out = (s: string) => process.stdout.write(`${s}\n`);

  if (values['dry-run']) {
    let total = 0;
    for (const t of targets) {
      const batch = await source.fetchSeason(t.league, t.season);
      const key = `${t.league}-${t.season}`;
      const ids = source.finished.get(key) ?? [];
      const left = archive ? (await archive.missing(key, ids)).length : 0;
      const calls = Math.ceil(left / group);
      total += calls;
      const stages: Record<string, number> = {};
      for (const o of batch.observations) tally(stages, o.stageCode);
      out(
        `${t.code} ${t.season}: finished ${ids.length} ${JSON.stringify(stages)}, details calls left: ${calls}`,
      );
    }
    out(
      `Dry run, nothing written. Calls: ${client.calls}. Full run: ${targets.length} + ${total} calls.`,
    );
    return;
  }

  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const report = await syncFixtures({
      source,
      store: new PrismaHistoryStore(prisma),
      now: () => databaseNow(prisma),
      seed: API_FOOTBALL_SEED,
      policy: 'HISTORY',
      targets: targets.map((t) => ({
        providerCompetitionCode: t.league,
        seasonStartYear: t.season,
      })),
    });
    const details: Record<string, object> = {};
    let stopped: string | null = null;
    for (const [i, b] of report.batches.entries()) {
      const t = targets[i];
      const codesSeen: Record<string, number> = {};
      for (const a of b.anomalies) tally(codesSeen, a.code);
      const parts = [
        `${t.code} ${t.season}: ${b.failure ?? 'OK'}`,
        `finished ${b.observations}`,
        `created ${b.matchesCreated}`,
        `kept ${b.matchesKept}`,
        `unresolved clubs ${b.queuedTeams} (${b.skippedUnresolvedTeams} matches)`,
        JSON.stringify(codesSeen),
      ];
      const key = `${t.league}-${t.season}`;
      const ids = source.finished.get(key);
      if (archive && ids) {
        stopped ??= await archive.download(client, key, ids, group);
        const coverage = await archive.coverage(key);
        details[key] = { expected: ids.length, ...coverage };
        parts.push(
          `details ${coverage.archived}/${ids.length}, team xG ${coverage.withTeamXg}`,
        );
      }
      out(parts.join(', '));
      for (const a of b.anomalies)
        if (a.code === 'RESULT_DISAGREES') out(`  ${a.code} ${a.detail}`);
    }
    out(`Calls: ${client.calls}.`);
    if (stopped)
      out(`Details incomplete: ${stopped} Run the same command to resume.`);
    writeJsonReport(values.report, {
      ...report,
      details,
      calls: client.calls,
      stopped,
    });
    const failed = report.batches.flatMap((b, i) =>
      b.failure
        ? [
            `${targets[i].code}/${targets[i].season} (${b.failure}: ${b.anomalies.find((a) => a.code === b.failure)?.detail ?? ''})`,
          ]
        : [],
    );
    if (failed.length > 0)
      throw new Error(`Incomplete import: ${failed.join(', ')}.`);
  });
}

runCli(main);
