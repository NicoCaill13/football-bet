/**
 * Cups and European competitions whose fixture DATES are stored, for rest and match density only.
 * Never synchronised as matches nor forecast. `leagues`: every club of these leagues must be
 * linked to the provider first, otherwise its cup matches would be missing in silence.
 */
export interface CalendarCompetition {
  readonly code: string;
  readonly providerId: string;
  readonly leagues: readonly string[];
}

const FIVE_LEAGUES = ['L1', 'LL', 'PL', 'SA', 'BUN'];

/** API-Football league ids, checked on the provider on 28 December 2026. */
export const CALENDAR_COMPETITIONS: readonly CalendarCompetition[] = [
  { code: 'COUPE_DE_FRANCE', providerId: '66', leagues: ['L1'] },
  { code: 'TROPHEE_DES_CHAMPIONS', providerId: '526', leagues: ['L1'] },
  { code: 'COPA_DEL_REY', providerId: '143', leagues: ['LL'] },
  { code: 'SUPERCOPA_ES', providerId: '556', leagues: ['LL'] },
  { code: 'FA_CUP', providerId: '45', leagues: ['PL'] },
  { code: 'LEAGUE_CUP', providerId: '48', leagues: ['PL'] },
  { code: 'COMMUNITY_SHIELD', providerId: '528', leagues: ['PL'] },
  { code: 'COPPA_ITALIA', providerId: '137', leagues: ['SA'] },
  { code: 'SUPERCOPPA_IT', providerId: '547', leagues: ['SA'] },
  { code: 'DFB_POKAL', providerId: '81', leagues: ['BUN'] },
  { code: 'SUPERCUP_DE', providerId: '529', leagues: ['BUN'] },
  { code: 'UCL', providerId: '2', leagues: FIVE_LEAGUES },
  { code: 'UEL', providerId: '3', leagues: FIVE_LEAGUES },
  { code: 'UECL', providerId: '848', leagues: FIVE_LEAGUES },
];
