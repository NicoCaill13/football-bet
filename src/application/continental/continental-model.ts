import { applyDixonColes, estimateRho } from '../../domain/model/dixon-coles';
import {
  ContinentalFit,
  ContinentalFixture,
  continentalRates,
  fitContinental,
  LeagueEffects,
} from '../../domain/model/continental-fit';
import {
  buildLeagueTimeline,
  decisionFor,
  LeagueMatchRecord,
} from '../../domain/model/information-set';
import { checkLeagueLinks } from '../../domain/model/league-graph';
import {
  NationalStrength,
  NationalStrengths,
} from '../../domain/model/national-strengths';
import { isBttsYes, isOver25 } from '../../domain/model/metrics';
import {
  extractMarkets,
  MarketProbabilities,
  poissonScoreMatrix,
} from '../../domain/model/score-matrix';
import {
  Instant,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from '../../domain/shared/instant';
import { AvailabilityMode } from '../../domain/temporal/availability';

/** kappa = null means no league effect (kappa = Infinity, which JSON cannot carry). */
export interface ContinentalVariant {
  readonly effects: LeagueEffects;
  readonly kappa: number | null;
  readonly halfLifeDays: number;
}

export const variantKey = (v: ContinentalVariant): string =>
  `${v.effects}|kappa=${v.kappa ?? 'inf'}|halfLife=${v.halfLifeDays}`;

export interface VariantPrediction {
  readonly expectedGoals: { readonly home: number; readonly away: number };
  readonly poisson: MarketProbabilities;
  /** Measured only: rho estimated on the same continental matches. */
  readonly dixonColes: MarketProbabilities | null;
}

export interface ContinentalRow {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly kickoffAt: Instant;
  readonly decisionAt: Instant;
  readonly homeLeague: string;
  readonly awayLeague: string;
  readonly homeGoals: number;
  readonly awayGoals: number;
  readonly trainingMatches: number;
  /** Outcome frequencies of every past continental result known at T. */
  readonly frequencies: MarketProbabilities;
  /** By variantKey. */
  readonly variants: Readonly<Record<string, VariantPrediction>>;
}

export interface ContinentalRun {
  readonly rows: readonly ContinentalRow[];
  /** Skipped targets by season then reason; a skipped match is never given a strength. */
  readonly skips: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

interface TrainingRow {
  readonly at: Instant;
  readonly record: LeagueMatchRecord;
  readonly home: NationalStrength;
  readonly away: NationalStrength;
}

interface Fitted {
  readonly fit: ContinentalFit;
  readonly rho: number | null;
}

/**
 * Walk-forward predictions of one continental competition at one horizon. Every training match
 * keeps the national strengths known `trainingHorizonMinutes` before its own kickoff; its result
 * enters only from its availability instant, and never changes a club strength.
 */
export function runContinental(input: {
  readonly records: readonly LeagueMatchRecord[];
  readonly mode: AvailabilityMode;
  readonly strengths: NationalStrengths;
  readonly leagueCodes: readonly string[];
  readonly minimumLeagueLinks: number;
  readonly trainingHorizonMinutes: number;
  readonly horizonMinutes: number;
  readonly targetSeasons: ReadonlySet<string>;
  readonly variants: readonly ContinentalVariant[];
}): ContinentalRun {
  const { strengths, mode } = input;
  const leagueIndex = new Map(input.leagueCodes.map((c, i) => [c, i]));
  const results = buildLeagueTimeline(input.records, mode).results;
  const training: TrainingRow[] = [];
  for (const { at, record } of results) {
    const t = (record.schedule.scheduledKickoffAt -
      input.trainingHorizonMinutes * MS_PER_MINUTE) as Instant;
    const home = strengths.at(record.homeTeamId, record.seasonLabel, t);
    const away = strengths.at(record.awayTeamId, record.seasonLabel, t);
    if (home.ok && away.ok) {
      training.push({ at, record, home: home.value, away: away.value });
    }
  }

  const fixture = (
    record: LeagueMatchRecord,
    home: NationalStrength,
    away: NationalStrength,
  ): ContinentalFixture => ({
    homeLeague: leagueIndex.get(home.leagueCode)!,
    awayLeague: leagueIndex.get(away.leagueCode)!,
    isNeutralVenue: record.schedule.isNeutralVenue,
    homeOffset: home.attack + away.defence,
    awayOffset: away.attack + home.defence,
  });

  // Training rows are sorted by availability, so a prefix length identifies the inputs.
  const fits = new Map<string, Fitted | null>();
  const fitted = (n: number, variant: ContinentalVariant): Fitted | null => {
    const key = `${n}|${variantKey(variant)}`;
    const known = fits.get(key);
    if (known !== undefined) return known;
    const past = training.slice(0, n);
    const latest = Math.max(
      ...past.map((r) => r.record.schedule.scheduledKickoffAt),
    );
    const matches = past.map((r) => ({
      ...fixture(r.record, r.home, r.away),
      homeGoals: r.record.result!.homeGoals,
      awayGoals: r.record.result!.awayGoals,
      weight:
        0.5 **
        ((latest - r.record.schedule.scheduledKickoffAt) /
          MS_PER_DAY /
          variant.halfLifeDays),
    }));
    const fit = fitContinental({
      leagueCount: input.leagueCodes.length,
      matches,
      kappa: variant.kappa ?? Infinity,
      effects: variant.effects,
    });
    let value: Fitted | null = null;
    if (fit.ok) {
      const rho = estimateRho(
        matches.map((m) => {
          const rates = continentalRates(fit.value, m);
          return {
            homeGoals: m.homeGoals,
            awayGoals: m.awayGoals,
            lambdaHome: rates.home,
            lambdaAway: rates.away,
            weight: m.weight,
          };
        }),
      );
      value = { fit: fit.value, rho: rho.ok ? rho.value.rho : null };
    }
    fits.set(key, value);
    return value;
  };

  const skips: Record<string, Record<string, number>> = {};
  const rows: ContinentalRow[] = [];
  const targets = input.records
    .filter((r) => input.targetSeasons.has(r.seasonLabel))
    .sort(
      (a, b) =>
        a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
        (a.matchId < b.matchId ? -1 : 1),
    );
  for (const record of targets) {
    const row = predict(record);
    if (typeof row === 'string') {
      const season = (skips[record.seasonLabel] ??= {});
      season[row] = (season[row] ?? 0) + 1;
    } else rows.push(row);
  }
  return { rows, skips };

  function predict(record: LeagueMatchRecord): ContinentalRow | string {
    const decision = decisionFor(record, input.horizonMinutes, mode);
    if (!decision.ok) return decision.reason;
    const { decisionAt } = decision;
    const home = strengths.at(
      record.homeTeamId,
      record.seasonLabel,
      decisionAt,
    );
    if (!home.ok) return home.reason;
    const away = strengths.at(
      record.awayTeamId,
      record.seasonLabel,
      decisionAt,
    );
    if (!away.ok) return away.reason;
    const prior = training.filter((r) => r.at <= decisionAt);
    const links = checkLeagueLinks(
      prior.map((r) => ({
        homeLeague: r.home.leagueCode,
        awayLeague: r.away.leagueCode,
      })),
      home.value.leagueCode,
      away.value.leagueCode,
      input.minimumLeagueLinks,
    );
    if (links) return links;
    const target = fixture(record, home.value, away.value);
    const variants: Record<string, VariantPrediction> = {};
    for (const variant of input.variants) {
      const model = fitted(prior.length, variant);
      if (!model) return 'CONTINENTAL_FIT_FAILED';
      const expectedGoals = continentalRates(model.fit, target);
      const matrix = poissonScoreMatrix(expectedGoals.home, expectedGoals.away);
      if (!matrix.ok) return matrix.error;
      const dc =
        model.rho === null
          ? null
          : applyDixonColes(
              matrix.value,
              expectedGoals.home,
              expectedGoals.away,
              model.rho,
            );
      variants[variantKey(variant)] = {
        expectedGoals,
        poisson: extractMarkets(matrix.value),
        dixonColes: dc?.ok ? extractMarkets(dc.value.matrix) : null,
      };
    }
    return {
      matchId: record.matchId,
      seasonLabel: record.seasonLabel,
      kickoffAt: record.schedule.scheduledKickoffAt,
      decisionAt,
      homeLeague: home.value.leagueCode,
      awayLeague: away.value.leagueCode,
      homeGoals: record.result!.homeGoals,
      awayGoals: record.result!.awayGoals,
      trainingMatches: prior.length,
      frequencies: outcomeFrequencies(
        results.filter((r) => r.at <= decisionAt).map((r) => r.record),
      ),
      variants,
    };
  }
}

function outcomeFrequencies(
  records: readonly LeagueMatchRecord[],
): MarketProbabilities {
  const share = (test: (h: number, a: number) => boolean) =>
    records.filter((r) => test(r.result!.homeGoals, r.result!.awayGoals))
      .length / records.length;
  return {
    homeWin: share((h, a) => h > a),
    draw: share((h, a) => h === a),
    awayWin: share((h, a) => h < a),
    over25: share(isOver25),
    under25: share((h, a) => !isOver25(h, a)),
    bttsYes: share(isBttsYes),
    bttsNo: share((h, a) => !isBttsYes(h, a)),
  };
}
