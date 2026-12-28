import { EloConfig } from '../../domain/model/elo';
import { GoalModelConfig } from '../forecast/goal-forecaster';
import { JsonValue } from './json-value';

const SOURCES = ['POISSON', 'DIXON_COLES', 'ELO', 'MARKET'] as const;

export interface ConsensusFitDto {
  readonly kind: 'INDEPENDENT' | 'CONSENSUS';
  readonly sources: readonly (typeof SOURCES)[number][];
  readonly weights: Readonly<Record<string, number>> | null;
  readonly calibration: readonly number[] | null;
}

/** Part of a comparison report read back by the bootstrap. */
export interface ComparisonReportDto {
  readonly version: string;
  readonly engineVersion: string;
  readonly configSha256: string;
  readonly datasetSha256: string;
  readonly selections: readonly {
    readonly horizonMinutes: number;
    readonly poisson: GoalModelConfig;
    readonly elo: EloConfig;
  }[];
  readonly horizons: readonly {
    readonly horizonMinutes: number;
    readonly markets: readonly {
      readonly market: string;
      readonly fits: readonly ConsensusFitDto[];
    }[];
  }[];
}

export function parseComparisonReport(text: string): ComparisonReportDto {
  const report = JsonValue.parse(text, 'comparison report');
  return {
    version: report.field('version').string(),
    engineVersion: report.field('engineVersion').string(),
    configSha256: report.field('configSha256').string(),
    datasetSha256: report.field('datasetSha256').string(),
    selections: report.field('selections').array((s) => ({
      horizonMinutes: s.field('horizonMinutes').number(),
      poisson: goalModelConfig(s.field('poisson').field('config')),
      elo: eloConfig(s.field('elo').field('config')),
    })),
    horizons: report.field('horizons').array((h) => ({
      horizonMinutes: h.field('horizonMinutes').number(),
      markets: h
        .field('consensus')
        .field('markets')
        .array((m) => ({
          market: m.field('market').string(),
          fits: m.field('fits').array(consensusFit),
        })),
    })),
  };
}

function goalModelConfig(config: JsonValue): GoalModelConfig {
  const xiPerDay = config.field('xiPerDay').optional((v) => v.number());
  return {
    halfLifeDays: config.field('halfLifeDays').number(),
    nu: config.field('nu').number(),
    promotedTeamPrior: config.field('promotedTeamPrior').boolean(),
    ...(xiPerDay === undefined ? {} : { xiPerDay }),
  };
}

const eloConfig = (config: JsonValue): EloConfig => ({
  initialRating: config.field('initialRating').number(),
  k: config.field('k').number(),
  homeAdvantage: config.field('homeAdvantage').number(),
  seasonRegression: config.field('seasonRegression').number(),
});

const consensusFit = (fit: JsonValue): ConsensusFitDto => ({
  kind: fit.field('kind').oneOf(['INDEPENDENT', 'CONSENSUS']),
  sources: fit.field('sources').array((s) => s.oneOf(SOURCES)),
  weights: fit
    .field('weights')
    .nullable((weights) => weights.record((w) => w.number())),
  calibration: fit
    .field('calibration')
    .nullable((calibration) => calibration.array((c) => c.number())),
});
