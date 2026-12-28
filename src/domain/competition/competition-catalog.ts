/**
 * V1.0 competition reference catalog, plus the context leagues that feed UCL club strengths.
 *
 * Internal codes only: provider codes (e.g. football-data.co.uk divisions) are mapped through
 * ProviderEntityMapping, never here. Competition-specific behaviour belongs in configuration,
 * not in code branching on these codes.
 */
export type CompetitionCode =
  | 'L1'
  | 'LL'
  | 'PL'
  | 'SA'
  | 'BUN'
  | 'UCL'
  | 'UEL'
  | 'UECL'
  | 'PPL'
  | 'DED'
  | 'BEL'
  | 'TUR'
  | 'GRE'
  | 'AUT'
  | 'NOR'
  | 'UKR'
  | 'CZE'
  | 'AZE'
  | 'SVK';

export type CompetitionKind = 'DOMESTIC_LEAGUE' | 'CONTINENTAL_CLUB';

/**
 * IN_PIPELINE: part of the current stage pipeline (historical ingestion, fixture sync, prediction).
 * DECLARED_OUT_OF_PIPELINE: declared for V1.0, outside the Stage 1 pipeline. Says nothing about
 * source availability. Consumers must skip it and report it as not covered, never fail on it.
 * CONTINENTAL_PIPELINE: forecast only by the continental run, and only between clubs of two
 * IN_PIPELINE leagues (Stage 3 rule, fixed before the 2025-2026 test was read).
 * CONTEXT_ONLY: results stored to estimate club strengths. The league itself is never forecast;
 * UCL matches involving its clubs are scored as a separate group, never published.
 */
export type CompetitionStatus =
  | 'IN_PIPELINE'
  | 'CONTINENTAL_PIPELINE'
  | 'DECLARED_OUT_OF_PIPELINE'
  | 'CONTEXT_ONLY';

export interface CompetitionDefinition {
  readonly code: CompetitionCode;
  readonly name: string;
  readonly kind: CompetitionKind;
  readonly status: CompetitionStatus;
}

export const COMPETITION_CATALOG: readonly CompetitionDefinition[] =
  Object.freeze([
    {
      code: 'L1',
      name: 'Ligue 1',
      kind: 'DOMESTIC_LEAGUE',
      status: 'IN_PIPELINE',
    },
    {
      code: 'LL',
      name: 'La Liga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'IN_PIPELINE',
    },
    {
      code: 'PL',
      name: 'Premier League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'IN_PIPELINE',
    },
    {
      code: 'SA',
      name: 'Serie A',
      kind: 'DOMESTIC_LEAGUE',
      status: 'IN_PIPELINE',
    },
    {
      code: 'BUN',
      name: 'Bundesliga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'IN_PIPELINE',
    },
    {
      code: 'UCL',
      name: 'UEFA Champions League',
      kind: 'CONTINENTAL_CLUB',
      status: 'CONTINENTAL_PIPELINE',
    },
    {
      code: 'UEL',
      name: 'UEFA Europa League',
      kind: 'CONTINENTAL_CLUB',
      status: 'DECLARED_OUT_OF_PIPELINE',
    },
    {
      code: 'UECL',
      name: 'UEFA Conference League',
      kind: 'CONTINENTAL_CLUB',
      status: 'DECLARED_OUT_OF_PIPELINE',
    },
    {
      code: 'PPL',
      name: 'Primeira Liga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'DED',
      name: 'Eredivisie',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    // Leagues of the other 2026-2027 UCL clubs. Not used by any published model.
    {
      code: 'BEL',
      name: 'Belgian Pro League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'TUR',
      name: 'Süper Lig',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'GRE',
      name: 'Super League Greece',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'AUT',
      name: 'Austrian Bundesliga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'NOR',
      name: 'Eliteserien',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'UKR',
      name: 'Ukrainian Premier League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'CZE',
      name: 'Czech First League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'AZE',
      name: 'Azerbaijan Premier League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
    {
      code: 'SVK',
      name: 'Slovak Super Liga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'CONTEXT_ONLY',
    },
  ] as const satisfies readonly CompetitionDefinition[]);

export class CompetitionNotForecastableError extends Error {}

/**
 * Every run producing forecasts calls this first. A league run only accepts IN_PIPELINE; the
 * continental run only accepts CONTINENTAL_PIPELINE, so neither can take the other's targets.
 */
export function assertForecastable(
  codes: readonly string[],
  required: 'IN_PIPELINE' | 'CONTINENTAL_PIPELINE' = 'IN_PIPELINE',
): void {
  for (const code of codes) {
    const status = COMPETITION_CATALOG.find((c) => c.code === code)?.status;
    if (status !== required) {
      throw new CompetitionNotForecastableError(
        `No forecast allowed for ${code}: ${status ?? 'UNKNOWN_COMPETITION'}.`,
      );
    }
  }
}

/** Leagues of the national prediction run, in catalog order. */
export const FORECAST_LEAGUES: readonly string[] = Object.freeze(
  COMPETITION_CATALOG.filter((c) => c.status === 'IN_PIPELINE').map(
    (c) => c.code,
  ),
);

/** Every competition with published forecasts, in catalog order. */
export const FORECAST_COMPETITIONS: readonly string[] = Object.freeze(
  COMPETITION_CATALOG.filter(
    (c) => c.status === 'IN_PIPELINE' || c.status === 'CONTINENTAL_PIPELINE',
  ).map((c) => c.code),
);

/** True for the leagues whose clubs may be forecast. */
export const isForecastLeague = (code: string): boolean =>
  FORECAST_LEAGUES.includes(code);

/** True for the leagues stored only to estimate club strengths. */
export const isContextOnly = (code: string): boolean =>
  COMPETITION_CATALOG.some(
    (c) => c.code === code && c.status === 'CONTEXT_ONLY',
  );
