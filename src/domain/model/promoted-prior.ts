import { seasonStartYear } from '../history/season';

/**
 * Prior for promoted teams (spec "A priori des promus"). A team is promoted into a league for
 * season s when it plays season s, not season s-1, and season s-1 of that league exists in the
 * known data; otherwise it is NOT identifiable and keeps the neutral prior.
 *
 * Centres are estimated from earlier promotions only (seasons s' < s, results available at T):
 *   attack  = ln( sum goals scored   / sum league-mean goals for the same venue )
 *   defence = ln( sum goals conceded / sum league-mean goals for the opposite venue )
 * (defence is a weakness: positive means conceding more). Below MIN_PROMOTIONS known promoted
 * team-seasons the centre stays neutral. The fit centres and projects the prior (Q^T).
 */
export const MIN_PROMOTIONS = 3;
export const PROMOTED_PRIOR_VERSION = 'promoted-prior-goal-ratio-v1';

export interface SeasonMatch {
  readonly seasonLabel: string;
  readonly homeTeamId: string;
  readonly awayTeamId: string;
}

export interface SeasonResult extends SeasonMatch {
  readonly homeGoals: number;
  readonly awayGoals: number;
}

export interface PromotedPrior {
  readonly attack: Float64Array;
  readonly defence: Float64Array;
  readonly promotedTeams: readonly string[];
  readonly centre: { readonly attack: number; readonly defence: number } | null;
  readonly knownPromotions: number;
}

function membership(
  schedules: readonly SeasonMatch[],
): Map<number, Set<string>> {
  const bySeason = new Map<number, Set<string>>();
  for (const m of schedules) {
    const s = seasonStartYear(m.seasonLabel);
    const set = bySeason.get(s) ?? new Set<string>();
    set.add(m.homeTeamId);
    set.add(m.awayTeamId);
    bySeason.set(s, set);
  }
  return bySeason;
}

function promotedIn(
  bySeason: Map<number, Set<string>>,
  season: number,
): Set<string> {
  const current = bySeason.get(season);
  const previous = bySeason.get(season - 1);
  if (!current || !previous) return new Set();
  return new Set([...current].filter((t) => !previous.has(t)));
}

export function promotedTeamPrior(input: {
  /** Schedules known at T (any season of the league). */
  readonly schedules: readonly SeasonMatch[];
  /** Results available at T. */
  readonly results: readonly SeasonResult[];
  readonly targetSeason: string;
  /** Team order of the fit. */
  readonly teamIds: readonly string[];
}): PromotedPrior {
  const bySeason = membership(input.schedules);
  const target = seasonStartYear(input.targetSeason);
  const attack = new Float64Array(input.teamIds.length);
  const defence = new Float64Array(input.teamIds.length);
  const promotedNow = promotedIn(bySeason, target);

  let gf = 0;
  let ef = 0;
  let ga = 0;
  let ea = 0;
  let knownPromotions = 0;
  const seasons = [...bySeason.keys()]
    .filter((s) => s < target)
    .sort((a, b) => a - b);
  for (const s of seasons) {
    const promoted = promotedIn(bySeason, s);
    if (promoted.size === 0) continue;
    const results = input.results.filter(
      (r) => seasonStartYear(r.seasonLabel) === s,
    );
    if (results.length === 0) continue;
    let home = 0;
    let away = 0;
    for (const r of results) {
      home += r.homeGoals;
      away += r.awayGoals;
    }
    const meanHome = home / results.length;
    const meanAway = away / results.length;
    let seen = 0;
    for (const p of [...promoted].sort()) {
      let played = 0;
      for (const r of results) {
        if (r.homeTeamId === p) {
          gf += r.homeGoals;
          ef += meanHome;
          ga += r.awayGoals;
          ea += meanAway;
          played += 1;
        } else if (r.awayTeamId === p) {
          gf += r.awayGoals;
          ef += meanAway;
          ga += r.homeGoals;
          ea += meanHome;
          played += 1;
        }
      }
      if (played > 0) seen += 1;
    }
    knownPromotions += seen;
  }
  const centre =
    knownPromotions >= MIN_PROMOTIONS && gf > 0 && ef > 0 && ga > 0 && ea > 0
      ? { attack: Math.log(gf / ef), defence: Math.log(ga / ea) }
      : null;
  if (centre) {
    input.teamIds.forEach((id, i) => {
      if (promotedNow.has(id)) {
        attack[i] = centre.attack;
        defence[i] = centre.defence;
      }
    });
  }
  return {
    attack,
    defence,
    promotedTeams: [...promotedNow].sort(),
    centre,
    knownPromotions,
  };
}
