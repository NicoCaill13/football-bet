import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { variantKey } from '../../application/continental/continental-model';
import {
  ContinentalEvaluationReport,
  evaluateContinental,
} from '../../application/continental/evaluate-continental';
import { PairedComparison } from '../../domain/evaluation/paired-comparison';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import { PrismaBacktestDataSource } from '../../infrastructure/persistence/prisma-backtest-store';
import {
  cleanEngineVersion,
  gitEngineVersion,
} from '../../infrastructure/version/git-engine-version';
import { requireDatabaseUrl } from './require-database-url';
import { FROZEN_UCL_VARIANT } from '../../application/continental/ucl-settings';

const USAGE = `Usage: evaluate-ucl [--report <file.json>] [--unlock-test]
Walk-forward evaluation of 90-minute UCL probabilities. Reads the database, writes nothing to it.
Default: settings selection on 2024-2025; the 2025-2026 results are not loaded.
--unlock-test: single final evaluation on 2025-2026 with the frozen settings, from a clean commit.
Requires ENGINE_DATABASE_URL (loaded from .env).`;

const f = (v: number | null | undefined, d = 4) =>
  v === null || v === undefined ? '-' : v.toFixed(d);
const pair = (p: PairedComparison) =>
  `${f(p.meanDifference)} (se ${f(p.standardError)}, weeks ${p.blocks})`;

function print(r: ContinentalEvaluationReport): void {
  console.log(`${r.version} | ${r.phase} on ${r.season}`);
  console.log(`Engine ${r.engineVersion}`);
  console.log(`Dataset ${r.datasetSha256} | config ${r.configSha256}`);
  if (r.selection) {
    console.log(`Selection on ${r.selection.count} matches (mean Log-Loss)`);
    for (const g of r.selection.grid)
      console.log(`  ${variantKey(g.variant).padEnd(40)} ${f(g.criterion, 5)}`);
    const s = r.selection.separateEffects;
    console.log(
      `  separate effects - symmetric: ${s ? `${pair(s.comparison)} retained=${s.retained}` : 'not applicable'}`,
    );
  }
  console.log(`Selected ${variantKey(r.selected)}`);
  for (const h of r.horizons) {
    console.log(
      `\nH-${h.horizonMinutes}min | skips ${JSON.stringify(h.skips)}`,
    );
    for (const [name, g] of Object.entries(h.groups)) {
      console.log(`  ${name} n=${g.count} | Log-Loss mean 1X2 O/U2.5 BTTS`);
      for (const [m, s] of Object.entries(g.models))
        console.log(
          `    ${m.padEnd(22)} n=${s.count} ${f(s.meanLogLoss)} ${f(s.matchResult.logLoss)} ${f(s.overUnder25?.logLoss)} ${f(s.btts?.logLoss)}`,
        );
      for (const [ref, markets] of Object.entries(g.paired))
        for (const [market, p] of Object.entries(markets))
          console.log(`    selected - ${ref} ${market}: ${pair(p)}`);
      if (g.goals)
        console.log(
          `    goals predicted ${f(g.goals.predictedHome, 2)}-${f(g.goals.predictedAway, 2)} observed ${f(g.goals.observedHome, 2)}-${f(g.goals.observedAway, 2)}`,
        );
    }
  }
  console.log(
    `\nGate (${r.gate.group}, vs past frequencies): ${f(r.gate.meanDifference)} -> ${r.gate.passed ? 'PASS' : 'FAIL'}`,
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      report: { type: 'string' },
      'unlock-test': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  requireDatabaseUrl();
  const test = values['unlock-test'];
  const prisma = new PrismaClient();
  try {
    const report = await evaluateContinental({
      source: new PrismaBacktestDataSource(prisma),
      hasher: new Sha256Hasher(),
      // The single test must be reproducible from a commit: no way around a dirty tree.
      engineVersion: test ? cleanEngineVersion(false) : gitEngineVersion(),
      phase: test
        ? { kind: 'TEST', frozen: FROZEN_UCL_VARIANT }
        : { kind: 'SELECTION' },
    });
    print(report);
    if (values.report)
      writeFileSync(values.report, JSON.stringify(report, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
