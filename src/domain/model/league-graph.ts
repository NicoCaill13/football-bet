/** A past continental match between two leagues (possibly the same one). */
export interface LeagueLink {
  readonly homeLeague: string;
  readonly awayLeague: string;
}

export type LeagueLinkRejection =
  'LEAGUE_GRAPH_DISCONNECTED' | 'LEAGUE_LINKS_BELOW_MIN';

/**
 * Whether two leagues are comparable from past matches (spec 4.4): both in one connected
 * component of the league graph, each with at least `minimumLinks` matches against another
 * league. A gap between disconnected leagues would come from the penalty alone, so it is refused.
 */
export function checkLeagueLinks(
  links: readonly LeagueLink[],
  home: string,
  away: string,
  minimumLinks: number,
): LeagueLinkRejection | null {
  const neighbours = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const { homeLeague: a, awayLeague: b } of links) {
    if (a === b) continue;
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      neighbours.set(x, (neighbours.get(x) ?? new Set()).add(y));
      counts.set(x, (counts.get(x) ?? 0) + 1);
    }
  }
  const seen = new Set([home]);
  const queue = [home];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const n of neighbours.get(next) ?? []) {
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  if (!seen.has(away)) return 'LEAGUE_GRAPH_DISCONNECTED';
  return Math.min(counts.get(home) ?? 0, counts.get(away) ?? 0) < minimumLinks
    ? 'LEAGUE_LINKS_BELOW_MIN'
    : null;
}
