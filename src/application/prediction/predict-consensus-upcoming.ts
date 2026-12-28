import {
  CONSENSUS_INDEPENDENT_SETTINGS,
  ConsensusSettings,
} from '../consensus/consensus-settings';
import { createIndependentForecaster } from '../consensus/independent-forecaster';
import { DEFAULT_PREDICT_UPCOMING_CONFIG } from './predict-upcoming';
import {
  PredictUpcomingReport,
  PublishConfig,
  PublishDeps,
  publishLeagues,
} from './publish-leagues';

export const CONSENSUS_MODEL_VERSION = 'consensus-independent-frozen-v1';

export interface PredictConsensusConfig extends PublishConfig {
  readonly consensus: ConsensusSettings;
}

/** Same leagues, window and publication rules as the Poisson champion. */
export const CONSENSUS_PREDICT_CONFIG: PredictConsensusConfig = Object.freeze({
  runVersion: 'pre-match-consensus-run-v1',
  competitions: DEFAULT_PREDICT_UPCOMING_CONFIG.competitions,
  windowDays: DEFAULT_PREDICT_UPCOMING_CONFIG.windowDays,
  availabilityMode: DEFAULT_PREDICT_UPCOMING_CONFIG.availabilityMode,
  policy: DEFAULT_PREDICT_UPCOMING_CONFIG.policy,
  consensus: CONSENSUS_INDEPENDENT_SETTINGS,
});

/** Production run of CONSENSUS_INDEPENDENT, in observation: Poisson stays the reference. */
export function predictConsensusUpcoming(
  deps: PublishDeps & { readonly config?: PredictConsensusConfig },
): Promise<PredictUpcomingReport> {
  const config = deps.config ?? CONSENSUS_PREDICT_CONFIG;
  return publishLeagues(deps, {
    model: 'CONSENSUS_INDEPENDENT',
    modelVersion: CONSENSUS_MODEL_VERSION,
    config,
    forecasterOf: (records) =>
      createIndependentForecaster({
        records,
        mode: config.availabilityMode,
        settings: config.consensus,
      }),
  });
}

export type ObservationRun =
  | ({ readonly status: 'COMPLETED' } & PredictUpcomingReport)
  | { readonly status: 'FAILED'; readonly cause: string };

/**
 * Contains the failure of a model in observation: the reference predictions are already written,
 * so the failure is reported and never fails the command.
 */
export async function runInObservation(
  run: () => Promise<PredictUpcomingReport>,
): Promise<ObservationRun> {
  try {
    return { status: 'COMPLETED', ...(await run()) };
  } catch (error: unknown) {
    return {
      status: 'FAILED',
      cause: error instanceof Error ? error.message : String(error),
    };
  }
}
