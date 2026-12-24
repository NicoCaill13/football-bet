import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { MarketQuote } from '../../application/ports/backtest-store';
import {
  DEFAULT_FIXED_UNIT_CONFIG,
  runFixedUnit,
  SimulationEntry,
} from '../../application/simulation/run-fixed-unit';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import { PrismaMarketDataSource } from '../../infrastructure/persistence/prisma-backtest-store';
import { cleanEngineVersion } from '../../infrastructure/version/git-engine-version';
import { resourceReport } from './resource-report';

const USAGE = `Usage: simulate --bootstrap <bootstrap-report.json> [--report <file.json>] [--allow-dirty]
FIXED_UNIT simulation (spec 10.2 / 10.4) on the test seasons: P and Plow from the bootstrap
report, raw pre-closing offers of Bet365 and Pinnacle, min_ev = 2.5 %, one bet per match.
Refuses uncommitted changes (or a bootstrap report from an uncommitted tree) unless --allow-dirty.
Read-only, no network call. Requires ENGINE_DATABASE_URL (loaded from .env).`;

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      bootstrap: { type: 'string' },
      report: { type: 'string' },
      'allow-dirty': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !values.bootstrap) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const allowDirty = values['allow-dirty'] ?? false;
  const engineVersion = cleanEngineVersion(allowDirty);
  const bootstrapText = readFileSync(values.bootstrap, 'utf8');
  const bootstrap = JSON.parse(bootstrapText) as {
    version?: string;
    resultSha256?: string;
    provenance?: { engineVersion?: string };
    predictions?: SimulationEntry[];
  };
  if (!bootstrap.predictions) {
    throw new Error('The bootstrap report has no per-match predictions.');
  }
  const bootstrapEngine = bootstrap.provenance?.engineVersion;
  if (
    !allowDirty &&
    (bootstrapEngine === undefined || bootstrapEngine.endsWith('-dirty'))
  )
    throw new Error(
      `The bootstrap report has no committed engine version (${bootstrapEngine ?? 'missing'}).`,
    );
  const provenance = {
    engineVersion,
    bootstrap: {
      version: bootstrap.version ?? null,
      engineVersion: bootstrapEngine ?? null,
      resultSha256: bootstrap.resultSha256 ?? null,
      fileSha256: new Sha256Hasher().sha256(bootstrapText),
    },
  };
  if (!process.env.ENGINE_DATABASE_URL)
    throw new Error('ENGINE_DATABASE_URL is required.');
  const prisma = new PrismaClient();
  const quotes = new Map<string, readonly MarketQuote[]>();
  try {
    const source = new PrismaMarketDataSource(prisma);
    for (const code of [
      ...new Set(bootstrap.predictions.map((p) => p.competition)),
    ].sort())
      for (const [id, q] of await source.loadMarketQuotes(code))
        quotes.set(id, q);
  } finally {
    await prisma.$disconnect();
  }
  const report = runFixedUnit(
    bootstrap.predictions,
    quotes,
    DEFAULT_FIXED_UNIT_CONFIG,
  );
  const resources = resourceReport(started);
  const f = (x: number | null, d = 4) => (x === null ? '-' : x.toFixed(d));
  const print = (label: string, l: typeof report.overall) =>
    console.log(
      `${label.padEnd(15)} matches=${l.matches} bets=${l.bets} wins=${l.wins} noBet=${l.noBet} skip=${l.skipped} net=${f(l.net, 2)} ROI=${f(l.roi)} odds=${f(l.averageOdds, 2)} z=${f(l.netPerBet.z, 2)}`,
    );
  console.log(`Engine ${engineVersion}`);
  print('ALL', report.overall);
  for (const [c, l] of Object.entries(report.byCompetition)) print(c, l);
  for (const [m, l] of Object.entries(report.byMarket)) print(m, l);
  const skipCauses: Record<string, number> = {};
  for (const m of report.skippedMatches)
    for (const [cause, n] of Object.entries(m.exclusions))
      skipCauses[cause] = (skipCauses[cause] ?? 0) + (n ?? 0);
  console.log(
    `SKIP ${report.skippedMatches.length} matches; draw exclusions by cause ${JSON.stringify(skipCauses)}`,
  );
  console.log(`Resources ${JSON.stringify(resources)}`);
  if (values.report) {
    writeFileSync(
      values.report,
      `${JSON.stringify({ ...report, provenance, resources }, null, 2)}\n`,
    );
    console.log(`JSON report written to ${values.report}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
