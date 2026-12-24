import { DIXON_COLES_VERSION } from '../../domain/model/dixon-coles';
import { ELO_VERSION } from '../../domain/model/elo';
import {
  DEFAULT_ORDERED_LOGIT_SETTINGS,
  ORDERED_LOGIT_VERSION,
} from '../../domain/model/ordered-logit';
import {
  DEFAULT_SOLVER_SETTINGS,
  POISSON_SOLVER_VERSION,
} from '../../domain/model/poisson-fit';
import { RESIDUAL_MASS_LIMIT } from '../../domain/model/score-matrix';
import { horizonLabel } from '../forecast/prediction-records';
import { buildManifest } from '../manifests/manifest-builder';
import { POISSON_MODEL_VERSION } from '../models/champion';
import { Hasher } from '../ports/hasher';
import { LeagueDataset } from '../ports/league-data-source';
import { PredictionModel, PredictionStore } from '../ports/prediction-store';
import { RecordsByModel } from './compare-horizon';
import {
  COMPARISON_MODE,
  COMPARISON_VERSION,
  ComparisonConfig,
} from './comparison-config';
import { ComparisonReport, Selection } from './comparison-report';
import {
  CONSENSUS_MARKET_SERIES,
  CONSENSUS_VERSION,
} from './consensus-evaluation';

/** Archived series: the three Lot 3 families plus the two consensus families (spec 9.1). */
export const ARCHIVED_MODELS: readonly PredictionModel[] = [
  'POISSON',
  'DIXON_COLES',
  'ELO',
  'CONSENSUS_INDEPENDENT',
  'CONSENSUS_WITH_MARKET',
];

/** Manifests of every family, and predictions of the families to persist. */
export async function archiveComparison(input: {
  readonly store: PredictionStore;
  readonly hasher: Hasher;
  readonly engineVersion: string;
  readonly config: ComparisonConfig;
  readonly datasets: readonly LeagueDataset[];
  readonly selections: readonly Selection[];
  readonly records: RecordsByModel;
  readonly persistModels: readonly PredictionModel[];
}): Promise<Pick<ComparisonReport, 'manifests' | 'persisted'>> {
  const specs = modelSpecs(input.selections);
  const manifests: Record<string, string> = {};
  const persisted: Record<string, { inserted: number; existing: number }> = {};
  for (const model of ARCHIVED_MODELS) {
    const manifest = buildManifest({
      runKind: 'BACKTEST',
      engineVersion: input.engineVersion,
      modelVersion: specs[model].modelVersion,
      config: {
        comparison: COMPARISON_VERSION,
        perimeter: COMPARISON_MODE,
        validationSeasons: input.config.validationSeasons,
        testSeasons: input.config.testSeasons,
        ...specs[model].config,
      },
      datasets: input.datasets,
      hasher: input.hasher,
    });
    manifests[model] = manifest.manifestSha256;
    if (!input.persistModels.includes(model)) continue;
    const manifestId = await input.store.saveManifest(manifest);
    persisted[model] = await input.store.savePredictions(
      manifestId,
      input.records[model],
      model,
    );
  }
  return { manifests, persisted };
}

function modelSpecs(
  selections: readonly Selection[],
): Record<
  PredictionModel,
  { readonly modelVersion: string; readonly config: object }
> {
  const selected = (m: 'poisson' | 'dixonColes' | 'elo') =>
    Object.fromEntries(
      selections.map((s) => [horizonLabel(s.horizonMinutes), s[m].config]),
    );
  return {
    POISSON: {
      modelVersion: POISSON_MODEL_VERSION,
      config: {
        model: 'POISSON',
        selectedByHorizon: selected('poisson'),
        solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
        residualMassLimit: RESIDUAL_MASS_LIMIT,
      },
    },
    DIXON_COLES: {
      modelVersion: DIXON_COLES_VERSION,
      config: {
        model: 'DIXON_COLES',
        xgWeight: 0,
        selectedByHorizon: selected('dixonColes'),
        solver: { version: POISSON_SOLVER_VERSION, ...DEFAULT_SOLVER_SETTINGS },
        residualMassLimit: RESIDUAL_MASS_LIMIT,
      },
    },
    ELO: {
      modelVersion: ELO_VERSION,
      config: {
        model: 'ELO',
        calibration: 'ORDERED_LOGIT',
        calibrationSolver: {
          version: ORDERED_LOGIT_VERSION,
          ...DEFAULT_ORDERED_LOGIT_SETTINGS,
        },
        selectedByHorizon: selected('elo'),
      },
    },
    CONSENSUS_INDEPENDENT: {
      modelVersion: `${CONSENSUS_VERSION}-independent`,
      config: {
        model: 'CONSENSUS_INDEPENDENT',
        archived: 'independentProbability (calibrated, without market)',
        consensus: CONSENSUS_VERSION,
        members: {
          matchResult: ['POISSON', 'DIXON_COLES', 'ELO'],
          overUnder25: ['POISSON', 'DIXON_COLES'],
          btts: ['POISSON', 'DIXON_COLES'],
        },
        seasonsArchived: 'test',
      },
    },
    CONSENSUS_WITH_MARKET: {
      modelVersion: `${CONSENSUS_VERSION}-with-market`,
      config: {
        model: 'CONSENSUS_WITH_MARKET',
        archived: 'consensusProbability (calibrated, with market)',
        consensus: CONSENSUS_VERSION,
        marketSeries: CONSENSUS_MARKET_SERIES,
        members: {
          matchResult: ['POISSON', 'DIXON_COLES', 'ELO', 'MARKET'],
          overUnder25: ['POISSON', 'DIXON_COLES', 'MARKET'],
          btts: 'INDEPENDENT (no market odds in the CSVs)',
        },
        seasonsArchived: 'test',
      },
    },
  };
}
