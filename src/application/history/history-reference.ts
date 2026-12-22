import { COMPETITION_CATALOG } from '../../domain/competition/competition-catalog';
import { ReferenceSeed } from '../ports/history-store';

/** Provider code of football-data.co.uk in the engine database. */
export const FOOTBALL_DATA_CO_UK = 'FOOTBALL_DATA_CO_UK';

/** Regular-season stage code: one fixture per (home, away) pair and season in these leagues. */
export const REGULAR_SEASON_STAGE = 'REGULAR_SEASON';

/**
 * Reference data written idempotently before any import. Provider division codes are mapped to
 * internal competition codes here, as configuration; the catalog itself never holds them.
 */
export const FOOTBALL_DATA_CO_UK_SEED: ReferenceSeed = {
  provider: { code: FOOTBALL_DATA_CO_UK, name: 'football-data.co.uk' },
  competitions: COMPETITION_CATALOG.map((c) => ({
    code: c.code,
    name: c.name,
    kind: c.kind,
  })),
  operators: [
    { code: 'BET365', name: 'Bet365', kind: 'BOOKMAKER' },
    { code: 'PINNACLE', name: 'Pinnacle', kind: 'BOOKMAKER' },
    {
      code: 'MARKET_AVERAGE',
      name: 'Market average (Avg* columns, 2019-2020 onwards)',
      kind: 'PROVIDER_AGGREGATE',
    },
    {
      code: 'MARKET_AVERAGE_BETBRAIN',
      name: 'Market average (BbAv* columns, BetBrain, up to 2018-2019)',
      kind: 'PROVIDER_AGGREGATE',
    },
  ],
  competitionMappings: { F1: 'L1', SP1: 'LL', E0: 'PL', I1: 'SA', D1: 'BUN' },
};
