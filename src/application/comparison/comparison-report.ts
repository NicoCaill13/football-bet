import { PairedComparison } from '../../domain/evaluation/paired-comparison';
import { MarginMethod } from '../../domain/market/margin-removal';
import { EloConfig } from '../../domain/model/elo';
import { ConsensusReport } from './consensus-evaluation';
import { DualTemporalVariant } from './dual-temporal-model';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { ModelSummary } from './model-scores';

export interface GridLine {
  readonly config: GoalModelConfig | EloConfig | DualTemporalVariant;
  /** Selection criterion on the validation seasons (lower is better). */
  readonly criterion: number | null;
  readonly count: number;
}

export interface Selection {
  readonly horizonMinutes: number;
  readonly poisson: {
    readonly config: GoalModelConfig;
    readonly grid: readonly GridLine[];
  };
  readonly dixonColes: {
    readonly config: GoalModelConfig;
    readonly grid: readonly GridLine[];
  };
  readonly elo: {
    readonly config: EloConfig;
    readonly grid: readonly GridLine[];
  };
  /** Selected on its own constant validation perimeter (rows where every scale fits). */
  readonly dualTemporal: {
    readonly config: DualTemporalVariant;
    readonly grid: readonly GridLine[];
    readonly validationPerimeter: number;
  };
  /** Size of the constant validation perimeter used by the goal grids and the Elo grid. */
  readonly validationPerimeter: { readonly goal: number; readonly elo: number };
  /** Elo calibration failures summed over the whole validation grid (all configs, horizons). */
  readonly eloGridCalibrationSkips: number;
  readonly promotedPriorAblation: {
    readonly bestWithout: number | null;
    readonly bestWith: number | null;
  };
}

export interface MarketReferenceLine {
  readonly operator: string;
  readonly market: 'MATCH_RESULT' | 'OVER_UNDER_2_5';
  readonly phase: string;
  /** Margin removal method; MULTIPLICATIVE is the reference. */
  readonly method: MarginMethod;
  readonly count: number;
  /** Quotes of this series rejected for this method (input or distribution). */
  readonly invalid: number;
  readonly marketLogLoss: number | null;
  /** Paired loss difference (method - MULTIPLICATIVE) on matches valid for both; null for the reference. */
  readonly vsMultiplicative: PairedComparison | null;
  readonly vs: Readonly<
    Record<
      string,
      {
        readonly modelLogLoss: number | null;
        readonly paired: PairedComparison;
      }
    >
  >;
}

export interface HorizonComparison {
  readonly horizonMinutes: number;
  readonly principal: boolean;
  /** Constant perimeter: test matches predicted by Champion, Poisson, Dixon-Coles and Elo. */
  readonly perimeter: number;
  /** Dual time-scale rows skipped per competition (fit failures of any scale). */
  readonly dualTemporalSkipped: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  /** Elo decisions skipped for the selected config (validation + test seasons), by reason. */
  readonly eloSkipped: Readonly<
    Record<string, Readonly<Record<string, number>>>
  >;
  readonly byCompetition: Readonly<
    Record<string, Readonly<Record<string, ModelSummary>>>
  >;
  readonly overall: Readonly<Record<string, ModelSummary>>;
  readonly paired: Readonly<Record<string, PairedComparison>>;
  readonly market: readonly MarketReferenceLine[];
  /** Consensus and output calibration (weights and calibration on validation, metrics on test). */
  readonly consensus: ConsensusReport;
  readonly effectiveSampleSize: readonly {
    readonly threshold: number;
    readonly coverage: number;
    readonly poisson: ModelSummary;
  }[];
  readonly promotedPriorAblationTest: {
    readonly selectedPrior: boolean;
    readonly count: number;
    readonly selected: number | null;
    readonly flipped: number | null;
  };
  readonly rho: {
    readonly fits: number;
    readonly status: Readonly<Record<string, number>>;
    readonly failures: Readonly<Record<string, number>>;
    readonly clampedShare: number | null;
    readonly atBoundShare: number | null;
    readonly estimatedRhoQuantiles: readonly (number | null)[];
  };
}

export interface ComparisonReport {
  readonly version: string;
  readonly marginRemovalVersion: string;
  /** Dual time-scale challenger: reported only, not persisted (eta = 0 is the champion). */
  readonly dualTemporalVersion: string;
  readonly engineVersion: string;
  readonly datasetSha256: string;
  readonly configSha256: string;
  readonly strictPerimeter: {
    readonly admissible: number;
    readonly note: string;
  };
  readonly selections: readonly Selection[];
  readonly horizons: readonly HorizonComparison[];
  readonly manifests: Readonly<Record<string, string>>;
  readonly persisted: Readonly<
    Record<string, { inserted: number; existing: number }>
  >;
  readonly notes: readonly string[];
}

export interface RhoTraceLine {
  readonly matchId: string;
  readonly competition: string;
  readonly horizonMinutes: number;
  readonly estimatedRho: number;
  readonly effectiveRho: number;
  readonly rhoWasClamped: boolean;
  readonly status: string;
}
