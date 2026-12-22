/**
 * V1.0 competition reference catalog.
 *
 * Internal codes only: provider codes (e.g. football-data.co.uk divisions) are mapped through
 * ProviderEntityMapping, never here. Competition-specific behaviour belongs in configuration,
 * not in code branching on these codes.
 */
export type CompetitionCode =
  'L1' | 'LL' | 'PL' | 'SA' | 'BUN' | 'UCL' | 'UEL' | 'UECL';

export type CompetitionKind = 'DOMESTIC_LEAGUE' | 'CONTINENTAL_CLUB';

/**
 * IN_PIPELINE: part of the current stage pipeline (historical ingestion, fixture sync, prediction).
 * DECLARED_OUT_OF_PIPELINE: declared for V1.0, outside the Stage 1 pipeline. Says nothing about
 * source availability. Consumers must skip it and report it as not covered, never fail on it.
 */
export type CompetitionStatus = 'IN_PIPELINE' | 'DECLARED_OUT_OF_PIPELINE';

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
      status: 'DECLARED_OUT_OF_PIPELINE',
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
  ] as const satisfies readonly CompetitionDefinition[]);
