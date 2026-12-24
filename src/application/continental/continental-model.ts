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
  byKickoff,
  decisionFor,
  LeagueMatchRecord,
  LeagueTimeline,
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
import { tally } from '../../domain/shared/tally';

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

export interface ContinentalRow extends ContinentalForecast {
  readonly matchId: string;
  readonly seasonLabel: string;
  readonly kickoffAt: Instant;
  readonly decisionAt: Instant;
  readonly homeGoals: number;
  readonly awayGoals: number;
  /** Outcome frequencies of every past continental result known at T. */
  readonly frequencies: MarketProbabilities;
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

/** Forecast of one match at its decision instant; the target result is never read. */
export interface ContinentalForecast {
  readonly homeLeague: string;
  readonly awayLeague: string;
  readonly trainingMatches: number;
  /** By variantKey. */
  readonly variants: Readonly<Record<string, VariantPrediction>>;
}

export interface ContinentalModel {
  /** Continental results usable from their effective instant, sorted by it. */
  readonly results: LeagueTimeline['results'];
  /** Forecast from what is known at T, or the reason why there is none. */
  readonly forecast: (
    record: LeagueMatchRecord,
    decisionAt: Instant,
    strengths: NationalStrengths,
  ) => ContinentalForecast | string;
}

/**
 * Every training match keeps the national strengths known `trainingHorizonMinutes` before its
 * own kickoff; its result enters only from its availability instant, and never changes a club
 * strength. `trainingStrengths` rebuilds those past strengths; `mode` admits the results.
 */
export function buildContinentalModel(input: {
  readonly records: readonly LeagueMatchRecord[];
  readonly mode: AvailabilityMode;
  readonly trainingStrengths: NationalStrengths;
  readonly leagueCodes: readonly string[];
  readonly minimumLeagueLinks: number;
  readonly trainingHorizonMinutes: number;
  readonly variants: readonly ContinentalVariant[];
}): ContinentalModel {
  const leagueIndex = new Map(input.leagueCodes.map((c, i) => [c, i]));
  const results = buildLeagueTimeline(input.records, input.mode).results;
  const training: TrainingRow[] = [];
  for (const { at, record } of results) {
    const t = (record.schedule.scheduledKickoffAt -
      input.trainingHorizonMinutes * MS_PER_MINUTE) as Instant;
    const home = input.trainingStrengths.at(
      record.homeTeamId,
      record.seasonLabel,
      t,
    );
    const away = input.trainingStrengths.at(
      record.awayTeamId,
      record.seasonLabel,
      t,
    );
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

  return { results, forecast };

  function forecast(
    record: LeagueMatchRecord,
    decisionAt: Instant,
    strengths: NationalStrengths,
  ): ContinentalForecast | string {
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
      homeLeague: home.value.leagueCode,
      awayLeague: away.value.leagueCode,
      trainingMatches: prior.length,
      variants,
    };
  }
}

/** Walk-forward predictions of one continental competition at one horizon. */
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
  const model = buildContinentalModel({
    ...input,
    trainingStrengths: strengths,
  });
  const skips: Record<string, Record<string, number>> = {};
  const rows: ContinentalRow[] = [];
  const targets = input.records
    .filter((r) => input.targetSeasons.has(r.seasonLabel))
    .sort(byKickoff);
  const skip = (record: LeagueMatchRecord, reason: string) => {
    const season = (skips[record.seasonLabel] ??= {});
    tally(season, reason);
  };
  for (const record of targets) {
    const decision = decisionFor(record, input.horizonMinutes, mode);
    if (!decision.ok) {
      skip(record, decision.reason);
      continue;
    }
    const { decisionAt } = decision;
    const forecast = model.forecast(record, decisionAt, strengths);
    if (typeof forecast === 'string') {
      skip(record, forecast);
      continue;
    }
    rows.push({
      ...forecast,
      matchId: record.matchId,
      seasonLabel: record.seasonLabel,
      kickoffAt: record.schedule.scheduledKickoffAt,
      decisionAt,
      homeGoals: record.result!.homeGoals,
      awayGoals: record.result!.awayGoals,
      frequencies: outcomeFrequencies(
        model.results.filter((r) => r.at <= decisionAt).map((r) => r.record),
      ),
    });
  }
  return { rows, skips };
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
