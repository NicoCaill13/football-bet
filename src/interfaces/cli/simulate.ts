import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { MarketQuote } from '../../application/ports/backtest-store';
import {
  DEFAULT_FIXED_UNIT_CONFIG,
  runFixedUnit,
  SimulationEntry,
} from '../../application/simulation/run-fixed-unit';
import { PrismaMarketDataSource } from '../../infrastructure/persistence/prisma-backtest-store';
import { resourceReport } from './resource-report';

const USAGE = `Usage: simulate --bootstrap <bootstrap-report.json> [--report <file.json>]
FIXED_UNIT simulation (spec 10.2 / 10.4) on the test seasons: P and Plow from the bootstrap
report, raw pre-closing offers of Bet365 and Pinnacle, min_ev = 2.5 %, one bet per match.
Read-only, no network call. Requires ENGINE_DATABASE_URL (loaded from .env).`;

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      bootstrap: { type: 'string' },
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !values.bootstrap) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const bootstrap = JSON.parse(readFileSync(values.bootstrap, 'utf8')) as {
    predictions?: SimulationEntry[];
  };
  if (!bootstrap.predictions) {
    throw new Error('The bootstrap report has no per-match predictions.');
  }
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
  print('ALL', report.overall);
  for (const [c, l] of Object.entries(report.byCompetition)) print(c, l);
  for (const [m, l] of Object.entries(report.byMarket)) print(m, l);
  console.log(`Resources ${JSON.stringify(resources)}`);
  if (values.report) {
    writeFileSync(
      values.report,
      `${JSON.stringify({ ...report, resources }, null, 2)}\n`,
    );
    console.log(`JSON report written to ${values.report}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
