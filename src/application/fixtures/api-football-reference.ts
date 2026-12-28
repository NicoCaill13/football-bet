import { COMPETITION_CATALOG } from '../../domain/competition/competition-catalog';
import { ReferenceSeed } from '../ports/history-store';

export const API_FOOTBALL = 'API_FOOTBALL';

/** Provider league ids, checked on the provider coverage. No continental cup: not imported. */
export const API_FOOTBALL_SEED: ReferenceSeed = {
  provider: { code: API_FOOTBALL, name: 'API-Football' },
  competitions: COMPETITION_CATALOG.map((c) => ({
    code: c.code,
    name: c.name,
    kind: c.kind,
  })),
  operators: [],
  competitionMappings: {
    61: 'L1',
    140: 'LL',
    39: 'PL',
    135: 'SA',
    78: 'BUN',
    94: 'PPL',
    88: 'DED',
    144: 'BEL',
    203: 'TUR',
    197: 'GRE',
    218: 'AUT',
    103: 'NOR',
    333: 'UKR',
    345: 'CZE',
    419: 'AZE',
    332: 'SVK',
  },
};

/** Provider league id of an engine competition code. */
export function apiFootballLeague(code: string): string {
  const league = Object.entries(API_FOOTBALL_SEED.competitionMappings).find(
    ([, c]) => c === code,
  )?.[0];
  if (!league) throw new Error(`No API-Football league for ${code}.`);
  return league;
}
