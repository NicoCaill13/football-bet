import { checkLeagueLinks, LeagueLink } from './league-graph';

const link = (homeLeague: string, awayLeague: string, n = 1): LeagueLink[] =>
  Array.from({ length: n }, () => ({ homeLeague, awayLeague }));

describe('checkLeagueLinks', () => {
  it('refuses two disconnected components, however many matches they hold', () => {
    const links = [...link('A', 'B', 50), ...link('C', 'D', 50)];
    expect(checkLeagueLinks(links, 'A', 'C', 1)).toBe(
      'LEAGUE_GRAPH_DISCONNECTED',
    );
    expect(checkLeagueLinks(links, 'A', 'B', 5)).toBeNull();
  });

  it('accepts an indirect connection', () => {
    const links = [...link('A', 'B', 5), ...link('B', 'C', 5)];
    expect(checkLeagueLinks(links, 'A', 'C', 5)).toBeNull();
  });

  it('requires the minimum on both sides (4 refused, 5 accepted)', () => {
    const base = link('A', 'B', 10);
    expect(checkLeagueLinks([...base, ...link('C', 'A', 4)], 'A', 'C', 5)).toBe(
      'LEAGUE_LINKS_BELOW_MIN',
    );
    expect(
      checkLeagueLinks([...base, ...link('C', 'A', 5)], 'A', 'C', 5),
    ).toBeNull();
  });

  it('does not count matches inside one league as links', () => {
    expect(checkLeagueLinks(link('A', 'A', 20), 'A', 'A', 5)).toBe(
      'LEAGUE_LINKS_BELOW_MIN',
    );
    expect(checkLeagueLinks(link('A', 'A', 20), 'A', 'B', 5)).toBe(
      'LEAGUE_GRAPH_DISCONNECTED',
    );
  });
});
