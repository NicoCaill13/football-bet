import { blendStrengths } from '../../domain/model/dual-temporal';
import {
  decisionFor,
  informationAt,
  LeagueMatchRecord,
  LeagueTimeline,
} from '../../domain/model/information-set';
import {
  DEFAULT_SOLVER_SETTINGS,
  expectedGoals,
  fitPoisson,
  PoissonFit,
} from '../../domain/model/poisson-fit';
import {
  extractMarkets,
  MarketProbabilities,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
import { Instant } from '../../domain/shared/instant';
import { GoalModelConfig, xiOf } from './goal-models';

/** One point of the dual time-scale grid; the long scale is the champion configuration. */
export interface DualTemporalVariant {
  readonly shortHalfLifeDays: number;
  readonly eta: number;
}

export const variantKey = (v: DualTemporalVariant): string =>
  `${v.shortHalfLifeDays}|${v.eta}`;

export interface DualTemporalRow {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly kickoffAt: Instant;
  readonly decisionAt: Instant;
  readonly lockAt: Instant;
  readonly scheduleVersionId: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
  /** Gate: min over the two teams of N_eff in the LONG fit (same rule as the champion). */
  readonly minEffectiveMatches: number;
  /** Reported only: N_eff of the short fit is mechanically lower and does not gate. */
  readonly minEffectiveMatchesShort: number;
  /** Probabilities per variant key. */
  readonly variants: ReadonlyMap<string, MarketProbabilities>;
}

export interface DualTemporalDiagnostics {
  /** Distinct information sets fitted (each with the long and every short scale). */
  readonly informationSets: number;
  readonly skipped: Readonly<Record<string, number>>;
}

/**
 * Dual time-scale Poisson for one league: per information set, one long fit (the champion:
 * half-life, nu, no prior) and one short fit per short half-life (same nu), all cached by the
 * exact information-set key; each variant blends the parameters with its eta. Rows exist only
 * when the long fit and every short fit succeed, so all variants share one perimeter.
 */
export function runDualTemporal(input: {
  readonly timeline: LeagueTimeline;
  readonly records: readonly LeagueMatchRecord[];
  readonly long: GoalModelConfig;
  readonly variants: readonly DualTemporalVariant[];
  readonly horizonsMinutes: readonly number[];
  readonly seasons: ReadonlySet<string>;
}): {
  rows: Map<number, DualTemporalRow[]>;
  diagnostics: DualTemporalDiagnostics;
} {
  if (input.long.promotedTeamPrior) {
    throw new Error('The dual time scale blends prior-free fits only.');
  }
  const { timeline } = input;
  const shortHalfLives = [
    ...new Set(input.variants.map((v) => v.shortHalfLifeDays)),
  ].sort((a, b) => a - b);
  const scales = [
    { key: 'LONG', xiPerDay: xiOf(input.long) },
    ...shortHalfLives.map((d) => ({
      key: `SHORT_${d}`,
      xiPerDay: Math.LN2 / d,
    })),
  ];
  const cache = new Map<string, FittedScales | null>();
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  const rows = new Map<number, DualTemporalRow[]>();
  const targets = input.records
    .filter((r) => input.seasons.has(r.seasonLabel))
    .sort((a, b) => (a.matchId < b.matchId ? -1 : 1));

  for (const horizon of input.horizonsMinutes) {
    const out: DualTemporalRow[] = [];
    for (const target of targets) {
      const decision = decisionFor(target, horizon, timeline.mode);
      if (!decision.ok) {
        skip(decision.reason);
        continue;
      }
      // The information-set key does not depend on the decay: one key for every scale.
      const infoOf = (xiPerDay: number) =>
        informationAt(timeline, target, decision.decisionAt, {
          xiPerDay,
          nu: input.long.nu,
        });
      const key = infoOf(scales[0].xiPerDay).key;
      let entry = cache.get(key);
      if (entry === undefined) {
        entry = fitScales(scales, infoOf, skip);
        cache.set(key, entry);
      }
      if (!entry) {
        skip('FIT_FAILED');
        continue;
      }
      const { teamIds } = entry;
      const h = teamIds.indexOf(target.homeTeamId);
      const a = teamIds.indexOf(target.awayTeamId);
      const result = target.result;
      if (h < 0 || a < 0 || !result) {
        skip('TEAM_NOT_IN_FIT');
        continue;
      }
      const long = entry.fits.get('LONG')!;
      const variants = new Map<string, MarketProbabilities>();
      let minShort = Infinity;
      let matrixError: string | null = null;
      for (const v of input.variants) {
        const short = entry.fits.get(`SHORT_${v.shortHalfLifeDays}`)!;
        const sn = short.diagnostics.effectiveMatches;
        minShort = Math.min(minShort, sn[h], sn[a]);
        const rates = expectedGoals(blendStrengths(long, short, v.eta), h, a);
        const matrix = poissonScoreMatrix(rates.home, rates.away);
        if (!matrix.ok) {
          matrixError = matrix.error;
          break;
        }
        variants.set(variantKey(v), extractMarkets(matrix.value));
      }
      if (matrixError) {
        skip(matrixError);
        continue;
      }
      const ln = long.diagnostics.effectiveMatches;
      out.push({
        matchId: target.matchId,
        seasonLabel: target.seasonLabel,
        kickoffAt: target.schedule.scheduledKickoffAt,
        decisionAt: decision.decisionAt,
        lockAt: decision.lockAt,
        scheduleVersionId: target.schedule.versionId,
        homeGoals: result.homeGoals,
        awayGoals: result.awayGoals,
        minEffectiveMatches: Math.min(ln[h], ln[a]),
        minEffectiveMatchesShort: minShort,
        variants,
      });
    }
    rows.set(horizon, out);
  }
  return { rows, diagnostics: { informationSets: cache.size, skipped } };
}

interface FittedScales {
  readonly teamIds: readonly string[];
  readonly fits: ReadonlyMap<string, PoissonFit>;
}

function fitScales(
  scales: readonly { key: string; xiPerDay: number }[],
  infoOf: (xiPerDay: number) => ReturnType<typeof informationAt>,
  skip: (reason: string) => void,
): FittedScales | null {
  const fits = new Map<string, PoissonFit>();
  let teamIds: readonly string[] = [];
  for (const scale of scales) {
    const built = infoOf(scale.xiPerDay).build();
    teamIds = built.teamIds;
    const fit = fitPoisson(built.problem, DEFAULT_SOLVER_SETTINGS);
    if (!fit.ok) {
      skip(`${scale.key}_FIT_${fit.error}`);
      return null;
    }
    fits.set(scale.key, fit.value);
  }
  return { teamIds, fits };
}
