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
 * ACTIVE: a usable data source exists; historical ingestion, fixture sync and prediction apply.
 * DECLARED_NO_SOURCE: declared for V1.0 but no usable source (no paid plan subscribed).
 * Consumers must skip it and report it as not covered, never fail or silently drop it.
 */
export type CompetitionStatus = 'ACTIVE' | 'DECLARED_NO_SOURCE';

export interface CompetitionDefinition {
  readonly code: CompetitionCode;
  readonly name: string;
  readonly kind: CompetitionKind;
  readonly status: CompetitionStatus;
}

export const COMPETITION_CATALOG: readonly CompetitionDefinition[] =
  Object.freeze([
    { code: 'L1', name: 'Ligue 1', kind: 'DOMESTIC_LEAGUE', status: 'ACTIVE' },
    { code: 'LL', name: 'La Liga', kind: 'DOMESTIC_LEAGUE', status: 'ACTIVE' },
    {
      code: 'PL',
      name: 'Premier League',
      kind: 'DOMESTIC_LEAGUE',
      status: 'ACTIVE',
    },
    { code: 'SA', name: 'Serie A', kind: 'DOMESTIC_LEAGUE', status: 'ACTIVE' },
    {
      code: 'BUN',
      name: 'Bundesliga',
      kind: 'DOMESTIC_LEAGUE',
      status: 'ACTIVE',
    },
    {
      code: 'UCL',
      name: 'UEFA Champions League',
      kind: 'CONTINENTAL_CLUB',
      status: 'DECLARED_NO_SOURCE',
    },
    {
      code: 'UEL',
      name: 'UEFA Europa League',
      kind: 'CONTINENTAL_CLUB',
      status: 'DECLARED_NO_SOURCE',
    },
    {
      code: 'UECL',
      name: 'UEFA Conference League',
      kind: 'CONTINENTAL_CLUB',
      status: 'DECLARED_NO_SOURCE',
    },
  ] as const satisfies readonly CompetitionDefinition[]);
