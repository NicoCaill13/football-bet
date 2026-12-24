import { SeasonLabel } from '../history/season';
import { CompetitionCode } from './competition-catalog';

/**
 * Versioned formats of seasons synced from football-data.org history (spec 4.4). Competition-specific facts live here as data; consumers look
 * a season up and never branch on a competition code.
 */
export const SEASON_FORMAT_VERSION = 'season-format-v2';

/** ROUND_ROBIN: group or league phase. TWO_LEGGED: tie over two matches. SINGLE_MATCH: final. */
export type StageKind = 'ROUND_ROBIN' | 'TWO_LEGGED' | 'SINGLE_MATCH';

export interface StageFormat {
  readonly kind: StageKind;
  /** Declared here because the provider delivers no venue. */
  readonly isNeutralVenue: boolean;
}

/**
 * RECONSTRUCTED: past season collected after the fact; availability is ESTIMATED (spec 2).
 * OBSERVED: availability is the collection instant, whatever the date of the match.
 */
export type SeasonAvailability = 'RECONSTRUCTED' | 'OBSERVED';

export interface SeasonFormat {
  readonly competitionCode: CompetitionCode;
  readonly seasonLabel: SeasonLabel;
  readonly availability: SeasonAvailability;
  /** Keyed by stored stage code. */
  readonly stages: Readonly<Record<string, StageFormat>>;
}

const ROUND_ROBIN: StageFormat = { kind: 'ROUND_ROBIN', isNeutralVenue: false };
const TWO_LEGGED: StageFormat = { kind: 'TWO_LEGGED', isNeutralVenue: false };
const NEUTRAL_FINAL: StageFormat = {
  kind: 'SINGLE_MATCH',
  isNeutralVenue: true,
};

const UCL_GROUPS: SeasonFormat['stages'] = {
  GROUP_STAGE: ROUND_ROBIN,
  LAST_16: TWO_LEGGED,
  QUARTER_FINALS: TWO_LEGGED,
  SEMI_FINALS: TWO_LEGGED,
  FINAL: NEUTRAL_FINAL,
};

const UCL_LEAGUE_PHASE: SeasonFormat['stages'] = {
  LEAGUE_STAGE: ROUND_ROBIN,
  PLAYOFFS: TWO_LEGGED,
  LAST_16: TWO_LEGGED,
  QUARTER_FINALS: TWO_LEGGED,
  SEMI_FINALS: TWO_LEGGED,
  FINAL: NEUTRAL_FINAL,
};

const LEAGUE: SeasonFormat['stages'] = { REGULAR_SEASON: ROUND_ROBIN };

/** Context leagues follow the UCL rule: 2023 to 2025 reconstructed, 2026-2027 observed. */
const contextLeague = (competitionCode: CompetitionCode): SeasonFormat[] => [
  {
    competitionCode,
    seasonLabel: '2023-2024',
    availability: 'RECONSTRUCTED',
    stages: LEAGUE,
  },
  {
    competitionCode,
    seasonLabel: '2024-2025',
    availability: 'RECONSTRUCTED',
    stages: LEAGUE,
  },
  {
    competitionCode,
    seasonLabel: '2025-2026',
    availability: 'RECONSTRUCTED',
    stages: LEAGUE,
  },
  {
    competitionCode,
    seasonLabel: '2026-2027',
    availability: 'OBSERVED',
    stages: LEAGUE,
  },
];

export const SEASON_FORMATS: readonly SeasonFormat[] = Object.freeze([
  {
    competitionCode: 'UCL',
    seasonLabel: '2023-2024',
    availability: 'RECONSTRUCTED',
    stages: UCL_GROUPS,
  },
  {
    competitionCode: 'UCL',
    seasonLabel: '2024-2025',
    availability: 'RECONSTRUCTED',
    stages: UCL_LEAGUE_PHASE,
  },
  {
    competitionCode: 'UCL',
    seasonLabel: '2025-2026',
    availability: 'RECONSTRUCTED',
    stages: UCL_LEAGUE_PHASE,
  },
  {
    competitionCode: 'UCL',
    seasonLabel: '2026-2027',
    availability: 'OBSERVED',
    stages: UCL_LEAGUE_PHASE,
  },
  ...contextLeague('PPL'),
  ...contextLeague('DED'),
]);

export function findSeasonFormat(
  competitionCode: string,
  seasonLabel: string,
): SeasonFormat | null {
  return (
    SEASON_FORMATS.find(
      (f) =>
        f.competitionCode === competitionCode && f.seasonLabel === seasonLabel,
    ) ?? null
  );
}
