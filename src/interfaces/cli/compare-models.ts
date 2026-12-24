import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { compareModels } from '../../application/comparison/compare-models';
import { ComparisonReport } from '../../application/comparison/comparison-report';
import { ModelSummary } from '../../application/comparison/model-scores';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import {
  PrismaBacktestDataSource,
  PrismaMarketDataSource,
  PrismaPredictionStore,
} from '../../infrastructure/persistence/prisma-backtest-store';
import { PredictionModel } from '../../application/ports/backtest-store';
import {
  cleanEngineVersion,
  gitEngineVersion,
} from '../../infrastructure/version/git-engine-version';
import { requireDatabaseUrl } from './require-database-url';

const PERSISTABLE: readonly PredictionModel[] = [
  'POISSON',
  'DIXON_COLES',
  'ELO',
  'CONSENSUS_INDEPENDENT',
  'CONSENSUS_WITH_MARKET',
];

/** Comma-separated model families to persist; unknown names are refused. */
function parsePersistModels(
  raw: string | undefined,
): PredictionModel[] | undefined {
  if (raw === undefined) return undefined;
  const names = raw.split(',').map((x) => x.trim());
  const unknown = names.filter(
    (n) => !PERSISTABLE.includes(n as PredictionModel),
  );
  if (unknown.length > 0 || names.length === 0)
    throw new Error(
      `--persist-models: unknown family ${unknown.join(', ')} (allowed: ${PERSISTABLE.join(', ')}).`,
    );
  return names as PredictionModel[];
}

const f = (v: number | null | undefined, d = 4) =>
  v === null || v === undefined ? 'null' : v.toFixed(d);
const ll = (m: ModelSummary) =>
  `${f(m.matchResult.logLoss)} ${f(m.overUnder25?.logLoss ?? null)} ${f(m.btts?.logLoss ?? null)}`;

function print(r: ComparisonReport): void {
  console.log(`Comparison ${r.version} | engine ${r.engineVersion}`);
  console.log(`Dataset ${r.datasetSha256} | config ${r.configSha256}`);
  console.log(
    `STRICT perimeter admissible: ${r.strictPerimeter.admissible} (${r.strictPerimeter.note})`,
  );
  for (const s of r.selections) {
    console.log(
      `Selected @${s.horizonMinutes}min: Poisson ${JSON.stringify(s.poisson.config)} | DC ${JSON.stringify(
        s.dixonColes.config,
      )} | Elo ${JSON.stringify(s.elo.config)} | prior ablation (validation) without=${f(
        s.promotedPriorAblation.bestWithout,
      )} with=${f(s.promotedPriorAblation.bestWith)}`,
    );
    console.log(
      `  validation perimeter: goal=${s.validationPerimeter.goal} elo=${s.validationPerimeter.elo} | Elo grid calibration skips=${s.eloGridCalibrationSkips}`,
    );
    const dual = s.dualTemporal.grid
      .map(
        (g) =>
          `${(g.config as { shortHalfLifeDays: number }).shortHalfLifeDays}d/eta=${(g.config as { eta: number }).eta}:${f(g.criterion, 5)}`,
      )
      .join(' ');
    console.log(
      `  dual time scale: selected ${JSON.stringify(s.dualTemporal.config)} on ${s.dualTemporal.validationPerimeter} validation matches | ${dual}`,
    );
  }
  for (const h of r.horizons) {
    console.log('');
    console.log(
      `Horizon ${h.horizonMinutes}min${h.principal ? ' (principal)' : ''}: constant perimeter ${h.perimeter} test matches. Log-Loss 1X2 O/U2.5 BTTS`,
    );
    console.log(
      `  Elo skipped (selected config): ${JSON.stringify(h.eloSkipped)}`,
    );
    for (const [code, models] of Object.entries(h.byCompetition)) {
      for (const [m, s] of Object.entries(models)) {
        console.log(
          `  ${code.padEnd(4)} ${m.padEnd(17)} n=${String(s.count).padEnd(5)} ${ll(s)}`,
        );
      }
    }
    for (const [m, s] of Object.entries(h.overall)) {
      console.log(
        `  ALL  ${m.padEnd(17)} n=${String(s.count).padEnd(5)} ${ll(s)}`,
      );
    }
    for (const c of h.consensus.markets) {
      for (const fit of c.fits)
        console.log(
          `  consensus ${c.market}/${fit.kind} n_val=${fit.validationCount} weights=${JSON.stringify(fit.weights)} calibration=${JSON.stringify(fit.calibration)}${fit.error ? ` error=${fit.error}` : ''}`,
        );
      const o = c.overall;
      console.log(
        `  consensus ${c.market} test n=${c.testCount.independent} (with market ${c.testCount.withMarket}) ` +
          Object.entries(o)
            .map(([v, m]) => `${v}=${f(m!.logLoss)}`)
            .join(' '),
      );
      for (const [k, p] of Object.entries(c.paired))
        console.log(
          `    paired ${k.padEnd(36)} mean=${f(p.meanDifference, 5)} z=${f(p.z, 2)}`,
        );
    }
    for (const [k, p] of Object.entries(h.paired)) {
      console.log(
        `  paired ${k.padEnd(30)} mean=${f(p.meanDifference, 5)} se=${f(p.standardError, 5)} z=${f(p.z, 2)}`,
      );
    }
    for (const m of h.market) {
      const vs = Object.entries(m.vs)
        .map(([k, v]) => `${k}=${f(v.modelLogLoss)} (z=${f(v.paired.z, 2)})`)
        .join(' ');
      const ref =
        m.vsMultiplicative === null
          ? ''
          : ` vsMult=${f(m.vsMultiplicative.meanDifference, 5)} (z=${f(m.vsMultiplicative.z, 2)})`;
      console.log(
        `  market ${m.operator}/${m.market}/${m.phase}/${m.method} n=${m.count} invalid=${m.invalid} market=${f(m.marketLogLoss)}${ref} ${vs}`,
      );
    }
    for (const e of h.effectiveSampleSize) {
      console.log(
        `  Neff>=${e.threshold}: coverage ${f(e.coverage, 3)} Poisson ${ll(e.poisson)}`,
      );
    }
    const a = h.promotedPriorAblationTest;
    console.log(
      `  promoted prior (test): selected=${a.selectedPrior} n=${a.count} selected=${f(a.selected)} flipped=${f(a.flipped)}`,
    );
    console.log(
      `  rho: fits=${h.rho.fits} status=${JSON.stringify(h.rho.status)} failures=${JSON.stringify(
        h.rho.failures,
      )} clamped=${f(h.rho.clampedShare, 3)} atBound=${f(h.rho.atBoundShare, 3)} q[0,.1,.5,.9,1]=${h.rho.estimatedRhoQuantiles
        .map((v) => f(v, 4))
        .join(',')}`,
    );
  }
  console.log('');
  console.log(`Manifests ${JSON.stringify(r.manifests)}`);
  console.log(`Persisted ${JSON.stringify(r.persisted)}`);
  for (const n of r.notes) console.log(`Note: ${n}`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      report: { type: 'string' },
      'rho-trace': { type: 'string' },
      'no-persist': { type: 'boolean', default: false },
      'persist-models': { type: 'string' },
      'allow-dirty': { type: 'boolean', default: false },
    },
  });
  requireDatabaseUrl();
  const persist = !values['no-persist'];
  const persistModels = parsePersistModels(values['persist-models']);
  // Persisted manifests are immutable: they must point to a commit that reproduces them.
  const engineVersion = persist
    ? cleanEngineVersion(values['allow-dirty'] ?? false)
    : gitEngineVersion();
  const prisma = new PrismaClient();
  try {
    const { report, rhoTraces } = await compareModels({
      source: new PrismaBacktestDataSource(prisma),
      markets: new PrismaMarketDataSource(prisma),
      store: new PrismaPredictionStore(prisma),
      hasher: new Sha256Hasher(),
      engineVersion,
      persist,
      ...(persistModels ? { persistModels } : {}),
      onProgress: (m) => process.stderr.write(`${m}\n`),
    });
    print(report);
    if (values.report) {
      writeFileSync(values.report, JSON.stringify(report, null, 2));
      console.log(`JSON report written to ${values.report}`);
    }
    if (values['rho-trace']) {
      writeFileSync(
        values['rho-trace'],
        rhoTraces.map((t) => JSON.stringify(t)).join('\n') + '\n',
      );
      console.log(
        `Rho trace (${rhoTraces.length} lines) written to ${values['rho-trace']}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
