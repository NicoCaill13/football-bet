import { parseArgs } from 'node:util';
import {
  evaluatePublished,
  MarketEvaluations,
  ModelEvaluation,
  PublishedPair,
} from '../../application/evaluation/evaluate-published';
import { FORECAST_COMPETITIONS } from '../../domain/competition/competition-catalog';
import {
  EVALUATED_MARKETS,
  EvaluatedMarket,
} from '../../domain/evaluation/published-evaluation';
import { toIso } from '../../domain/shared/instant';
import { PrismaEvaluationReader } from '../../infrastructure/persistence/prisma-evaluation-reader';
import { runCli, utcDate, withPrisma, writeJsonReport } from './cli';
import { requireDatabaseUrl } from './require-database-url';

const USAGE = `Usage: evaluate-published [--competitions ${FORECAST_COMPETITIONS.join(',')}] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--report <file.json>]
Compares the published pre-match predictions with the final results: Log-Loss, Brier, accuracy,
gain over past outcome frequencies, drift and calibration, one block per model. The window is on
the kickoff date, UTC, --from included and --to excluded. Aggregates only; excluded matches are
counted by reason. CONSENSUS_INDEPENDENT is also compared
with POISSON on the matches evaluated for both. No verdict on a small sample. A detected drift keeps exit code 0.
Requires ENGINE_DATABASE_URL (loaded from .env). Read-only, no network call.`;

const MARKET_LABELS: Readonly<Record<EvaluatedMarket, string>> = {
  MATCH_RESULT: '1X2',
  OVER_UNDER_2_5: 'O/U 2.5',
  BTTS: 'BTTS',
};
const MIN_CALIBRATION_COUNT = 30;

const num = (v: number | null, digits = 3): string =>
  v === null ? '-' : v.toFixed(digits);
const pct = (v: number | null): string =>
  v === null ? '-' : `${(100 * v).toFixed(1)}%`;

function parseCompetitions(value: string | undefined): readonly string[] {
  if (value === undefined) return FORECAST_COMPETITIONS;
  const codes = [...new Set(value.split(',').map((c) => c.trim()))];
  const unknown = codes.filter((c) => !FORECAST_COMPETITIONS.includes(c));
  if (unknown.length > 0)
    throw new Error(
      `--competitions accepts ${FORECAST_COMPETITIONS.join(',')}, got "${unknown.join(',')}".`,
    );
  return codes;
}

function printGroup(title: string, markets: MarketEvaluations): void {
  for (const market of EVALUATED_MARKETS) {
    const e = markets[market];
    if (!e) continue;
    console.log(
      [
        `  ${title}`.padEnd(32),
        MARKET_LABELS[market].padEnd(7),
        String(e.count).padStart(5),
        String(e.weeks).padStart(5),
        num(e.logLoss).padStart(6),
        num(e.baselineLogLoss).padStart(6),
        num(e.gain.meanDifference).padStart(7),
        num(e.gain.z, 1).padStart(6),
        num(e.brier).padStart(6),
        pct(e.accuracy).padStart(6),
        ` ${e.verdict}`,
      ].join(' '),
    );
  }
}

function printModel(m: ModelEvaluation): void {
  const { coverage: c } = m;
  console.log(
    `\n${m.model}: published matches ${m.published} | evaluated ${m.evaluated} | corrected results ${m.correctedResults} | estimated availability ${m.estimatedAvailability}`,
  );
  console.log(`Excluded ${JSON.stringify(m.excluded)}`);
  console.log(
    `Coverage since ${c.from === null ? '-' : toIso(c.from)}: finished ${c.finished}, evaluated ${c.evaluated} (${pct(c.finished === 0 ? null : c.evaluated / c.finished)}), excluded ${c.excluded}, not published ${c.notPublished}`,
  );
  if (m.evaluated === 0) {
    console.log('No published match can be evaluated yet.');
    return;
  }
  console.log(
    `  ${'group'.padEnd(30)} market      n weeks     LL   base    gain      z  Brier    acc  verdict`,
  );
  printGroup('GLOBAL', m.global);
  for (const groups of [
    m.byCompetition,
    m.bySeason,
    m.recent,
    m.byModelVersion,
  ])
    for (const [title, markets] of Object.entries(groups))
      printGroup(title, markets);
  for (const market of EVALUATED_MARKETS) {
    const e = m.global[market];
    if (!e) continue;
    console.log(
      `Drift ${MARKET_LABELS[market]}: observed - announced LL ${num(e.confidenceGap.meanDifference)}, z ${num(e.confidenceGap.z, 1)} -> ${e.drift}`,
    );
  }
  for (const market of EVALUATED_MARKETS) {
    if (!m.global[market]) continue;
    console.log(`Calibration ${MARKET_LABELS[market]}:`);
    for (const bin of m.calibration[market])
      if (bin.count > 0)
        console.log(
          `  ${bin.lower.toFixed(1)}-${bin.upper.toFixed(1)} n=${bin.count} predicted ${pct(bin.meanPredicted)} observed ${pct(bin.observedFrequency)}${bin.count < MIN_CALIBRATION_COUNT ? ' (small sample)' : ''}`,
        );
  }
}

function printComparison(p: PublishedPair): void {
  console.log(
    `\n${p.challenger} against ${p.reference}: common matches ${p.common} | ${p.reference} only ${p.referenceOnly} | ${p.challenger} only ${p.challengerOnly} | forecast more than 1 h apart ${p.differentDecisionTime}`,
  );
  for (const market of EVALUATED_MARKETS) {
    const { gap, verdict } = p.markets[market];
    console.log(
      `  ${MARKET_LABELS[market].padEnd(7)} n ${gap.count}, weeks ${gap.blocks}, LL gap ${num(gap.meanDifference)} (negative: ${p.challenger} better), z ${num(gap.z, 1)} -> ${verdict}`,
    );
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      competitions: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      report: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const competitions = parseCompetitions(values.competitions);
  const from = utcDate('--from', values.from);
  const to = utcDate('--to', values.to);
  if (from !== null && to !== null && from >= to)
    throw new Error('--from must be before --to.');
  requireDatabaseUrl();
  await withPrisma(async (prisma) => {
    const report = await evaluatePublished({
      reader: new PrismaEvaluationReader(prisma),
      competitions,
      from,
      to,
    });
    console.log(`Checked at ${toIso(report.checkedAt)} (database clock)`);
    console.log(`Competitions ${competitions.join(',')}`);
    if (report.models.length === 0)
      console.log('No published prediction in this window.');
    for (const m of report.models) printModel(m);
    if (report.comparison) printComparison(report.comparison);
    writeJsonReport(values.report, report);
  });
}

runCli(main);
