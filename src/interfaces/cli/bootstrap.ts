import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { PrismaClient } from '.prisma/engine-client';
import {
  DrawResult,
  frozenChoicesFromReport,
  prepareBootstrap,
  prudentProbabilities,
  runBootstrapDraw,
  summarizeBootstrap,
} from '../../application/bootstrap/run-bootstrap';
import { DEFAULT_COMPARISON_CONFIG } from '../../application/comparison/compare-models';
import { datasetFingerprint } from '../../application/manifests/manifest-builder';
import { LeagueDataset } from '../../application/ports/backtest-store';
import { canonicalJson } from '../../domain/shared/canonical-json';
import { DEFAULT_BOOTSTRAP_CRITERION } from '../../domain/bootstrap/temporal-bootstrap';
import { Sha256Hasher } from '../../infrastructure/hashing/sha256-hasher';
import { PrismaBacktestDataSource } from '../../infrastructure/persistence/prisma-backtest-store';
import { cleanEngineVersion } from '../../infrastructure/version/git-engine-version';
import { resourceReport } from './resource-report';

const USAGE = `Usage: bootstrap --comparison <compare-report.json> [--draws 300] [--workers N] [--report <file.json>] [--allow-dirty]
Temporal bootstrap by UTC weeks (seed 42, quantile 0.1, >= 285 successes out of 300) of the
independent calibrated consensus against Poisson, per competition and market, on the test
seasons at the principal horizon. Frozen choices come from the comparison report, which must
have been produced with the default comparison configuration, on the same dataset, from a
committed tree. Refuses uncommitted changes unless --allow-dirty. Read-only, no network call.
Requires ENGINE_DATABASE_URL (loaded from .env).`;

async function main(): Promise<void> {
  const started = process.hrtime.bigint();
  const { values } = parseArgs({
    options: {
      comparison: { type: 'string' },
      draws: { type: 'string' },
      workers: { type: 'string' },
      report: { type: 'string' },
      'allow-dirty': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !values.comparison) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const allowDirty = values['allow-dirty'] ?? false;
  const engineVersion = cleanEngineVersion(allowDirty);
  const config = DEFAULT_COMPARISON_CONFIG;
  const hasher = new Sha256Hasher();
  const comparisonText = readFileSync(values.comparison, 'utf8');
  const comparison = JSON.parse(comparisonText);
  if (String(comparison.engineVersion).endsWith('-dirty') && !allowDirty)
    throw new Error(
      `The comparison report comes from an uncommitted tree (${comparison.engineVersion}).`,
    );
  const expected = hasher.sha256(canonicalJson(config));
  if (comparison.configSha256 !== expected) {
    throw new Error(
      'The comparison report was not produced with the default configuration.',
    );
  }
  const criterion = {
    ...DEFAULT_BOOTSTRAP_CRITERION,
    draws: values.draws
      ? Number(values.draws)
      : DEFAULT_BOOTSTRAP_CRITERION.draws,
  };
  const workers = Math.max(
    1,
    values.workers ? Number(values.workers) : availableParallelism() - 1,
  );
  const frozen = frozenChoicesFromReport(comparison, {
    horizonMinutes: config.primaryHorizonMinutes,
    testSeasons: config.testSeasons,
    minimumEffectiveSampleSize: config.minimumEffectiveSampleSize,
  });
  if (!process.env.ENGINE_DATABASE_URL)
    throw new Error('ENGINE_DATABASE_URL is required.');
  const prisma = new PrismaClient();
  const datasets: LeagueDataset[] = [];
  try {
    for (const code of config.competitions)
      datasets.push(
        await new PrismaBacktestDataSource(prisma).loadLeague(code),
      );
  } finally {
    await prisma.$disconnect();
  }
  const datasetSha256 = datasetFingerprint(datasets, hasher);
  if (comparison.datasetSha256 !== datasetSha256)
    throw new Error(
      'The engine dataset differs from the one of the comparison report.',
    );
  const ctx = prepareBootstrap(datasets, frozen);
  console.error(
    `weeks=${ctx.weeks.length} base perimeter ${JSON.stringify(ctx.basePerimeter)}`,
  );

  const draws: DrawResult[] = new Array(criterion.draws);
  if (workers === 1) {
    for (let i = 0; i < criterion.draws; i++) {
      draws[i] = runBootstrapDraw(ctx, criterion.seed, i);
      console.error(`draw ${i + 1}/${criterion.draws}`);
    }
  } else {
    const isTs = __filename.endsWith('.ts');
    const file = `${__dirname}/bootstrap-worker.${isTs ? 'ts' : 'js'}`;
    let done = 0;
    await Promise.all(
      Array.from({ length: workers }, (_, w) => {
        const indices: number[] = [];
        for (let i = w; i < criterion.draws; i += workers) indices.push(i);
        return new Promise<void>((resolve, reject) => {
          const worker = new Worker(file, {
            execArgv: isTs ? ['-r', 'ts-node/register/transpile-only'] : [],
            workerData: {
              datasets,
              frozen,
              basePerimeter: ctx.basePerimeter,
              seed: criterion.seed,
              indices,
            },
          });
          worker.on('message', (m: { index: number; result: DrawResult }) => {
            draws[m.index] = m.result;
            done++;
            console.error(`draw ${done}/${criterion.draws}`);
          });
          worker.on('error', reject);
          worker.on('exit', (code) =>
            code === 0
              ? resolve()
              : reject(new Error(`worker exited with ${code}`)),
          );
        });
      }),
    );
  }
  const report = summarizeBootstrap(ctx, draws, criterion);
  // Per-match final and prudent probabilities, consumed by engine:simulate (spec 10.4).
  const recordById = new Map(
    datasets.flatMap((d) =>
      d.records.map(
        (r) => [r.matchId, { code: d.competitionCode, r }] as const,
      ),
    ),
  );
  const predictions = [...prudentProbabilities(ctx, draws, criterion)].map(
    ([matchId, p]) => {
      const { code, r } = recordById.get(matchId)!;
      return {
        matchId,
        competition: code,
        kickoffAt: r.schedule.scheduledKickoffAt,
        homeGoals: r.result!.homeGoals,
        awayGoals: r.result!.awayGoals,
        ...p,
      };
    },
  );
  const provenance = {
    engineVersion,
    datasetSha256,
    comparison: {
      version: comparison.version as string,
      engineVersion: comparison.engineVersion as string,
      configSha256: comparison.configSha256 as string,
      fileSha256: hasher.sha256(comparisonText),
    },
  };
  // Fingerprint of everything computed (not of resources / worker count): equal across splits.
  const resultSha256 = hasher.sha256(
    canonicalJson({ ...report, provenance, predictions }),
  );
  const resources = resourceReport(started);
  console.log(`Engine ${engineVersion} | result ${resultSha256}`);
  for (const [code, byMarket] of Object.entries(report.results))
    for (const [market, s] of Object.entries(byMarket))
      console.log(
        `${code.padEnd(4)} ${market.padEnd(15)} ${s.verdict.padEnd(12)} successes=${s.successes}/${s.draws} q${s.quantile}=${s.gainQuantile?.toFixed(5) ?? '-'} mean=${s.gainMean?.toFixed(5) ?? '-'}`,
      );
  for (const [code, p] of Object.entries(report.perimeterByDraw))
    console.log(
      `${code.padEnd(4)} perimeter base=${p.base} meanEvaluated=${p.meanEvaluated.toFixed(1)} min=${p.minEvaluated} exclusions=${JSON.stringify(p.exclusions)}`,
    );
  console.log(`Match successes ${JSON.stringify(report.matchSuccesses)}`);
  console.log(`Resources ${JSON.stringify({ ...resources, workers })}`);
  if (values.report) {
    writeFileSync(
      values.report,
      `${JSON.stringify({ ...report, provenance, resultSha256, resources, workers, predictions })}\n`,
    );
    console.log(`JSON report written to ${values.report}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
