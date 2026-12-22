import { promotedTeamPrior, SeasonResult } from './promoted-prior';

function season(
  label: string,
  teams: string[],
  score: (h: string, a: string) => [number, number],
) {
  const out: SeasonResult[] = [];
  for (const h of teams) {
    for (const a of teams) {
      if (h === a) continue;
      const [hg, ag] = score(h, a);
      out.push({
        seasonLabel: label,
        homeTeamId: h,
        awayTeamId: a,
        homeGoals: hg,
        awayGoals: ag,
      });
    }
  }
  return out;
}

// Promoted teams (P*) score 1 at home / 0 away and concede 2 at home / 2 away; others 2-1.
const score = (h: string, a: string): [number, number] =>
  h.startsWith('P') ? [1, 2] : a.startsWith('P') ? [2, 0] : [2, 1];

describe('promotedTeamPrior', () => {
  const s1 = season('2015-2016', ['A', 'B', 'C', 'D'], score);
  const s2 = season('2016-2017', ['A', 'B', 'P1', 'P2'], score);
  const s3 = season('2017-2018', ['A', 'P1', 'P3', 'P4'], score);
  const s4 = season('2018-2019', ['A', 'P1', 'P3', 'P5'], score);
  const all = [...s1, ...s2, ...s3, ...s4];

  it('keeps a neutral prior when the previous season is unknown', () => {
    const r = promotedTeamPrior({
      schedules: s1,
      results: [],
      targetSeason: '2015-2016',
      teamIds: ['A', 'B', 'C', 'D'],
    });
    expect(r.promotedTeams).toEqual([]);
    expect([...r.attack, ...r.defence].every((v) => v === 0)).toBe(true);
  });

  it('stays neutral below the minimum number of known promotions', () => {
    const r = promotedTeamPrior({
      schedules: [...s1, ...s2, ...s3],
      results: [...s1, ...s2],
      targetSeason: '2017-2018',
      teamIds: ['A', 'P1', 'P3', 'P4'],
    });
    expect(r.knownPromotions).toBe(2);
    expect(r.centre).toBeNull();
    expect(r.promotedTeams).toEqual(['P3', 'P4']);
  });

  it('uses only earlier promotions and applies the centre to current promoted teams', () => {
    const r = promotedTeamPrior({
      schedules: all,
      results: [...s1, ...s2, ...s3],
      targetSeason: '2018-2019',
      teamIds: ['A', 'P1', 'P3', 'P5'],
    });
    expect(r.knownPromotions).toBe(4);
    expect(r.promotedTeams).toEqual(['P5']);
    expect(r.centre).not.toBeNull();
    expect(r.centre!.attack).toBeLessThan(0);
    expect(r.centre!.defence).toBeGreaterThan(0);
    expect(r.attack[3]).toBe(r.centre!.attack);
    expect(r.attack[0]).toBe(0);
    expect(r.attack[1]).toBe(0);
  });

  it('ignores results of the target season (no leakage)', () => {
    const base = {
      schedules: all,
      targetSeason: '2018-2019',
      teamIds: ['A', 'P1', 'P3', 'P5'],
    };
    const without = promotedTeamPrior({
      ...base,
      results: [...s1, ...s2, ...s3],
    });
    const withTarget = promotedTeamPrior({ ...base, results: all });
    expect(withTarget.centre).toEqual(without.centre);
  });
});
