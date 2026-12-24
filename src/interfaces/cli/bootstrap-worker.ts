import { parentPort, workerData } from 'node:worker_threads';
import {
  FrozenChoices,
  prepareBootstrap,
  runBootstrapDraw,
} from '../../application/bootstrap/run-bootstrap';
import { LeagueDataset } from '../../application/ports/league-data-source';

/** Worker thread for backtest bootstrap draws only (never part of an HTTP request path). */
interface BootstrapWorkerInput {
  readonly datasets: readonly LeagueDataset[];
  readonly frozen: FrozenChoices;
  readonly basePerimeter: Readonly<Record<string, number>>;
  readonly seed: number;
  readonly indices: readonly number[];
}

const input = workerData as BootstrapWorkerInput;
const ctx = prepareBootstrap(input.datasets, input.frozen, input.basePerimeter);
for (const index of input.indices) {
  parentPort!.postMessage({
    index,
    result: runBootstrapDraw(ctx, input.seed, index),
  });
}
