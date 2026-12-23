import { proposeTeamCandidates, StoredFinished } from './match-evidence';

const day = (d: number) => Date.UTC(2026, 7, d, 19, 0);
const stored = (
  d: number,
  home: string,
  away: string,
  hg: number,
  ag: number,
): StoredFinished => ({
  kickoffAt: day(d),
  homeTeamId: home,
  awayTeamId: away,
  homeGoals: hg,
  awayGoals: ag,
});

describe('proposeTeamCandidates (exact match evidence)', () => {
  const history = [
    stored(1, 'psg', 'om', 2, 0),
    stored(8, 'ol', 'psg', 1, 1),
    stored(15, 'psg', 'losc', 3, 2),
  ];
  const observed = [
    {
      kickoffAt: day(1),
      homeExternalId: '524',
      awayExternalId: '516',
      homeGoals: 2,
      awayGoals: 0,
    },
    {
      kickoffAt: day(8),
      homeExternalId: '523',
      awayExternalId: '524',
      homeGoals: 1,
      awayGoals: 1,
    },
    {
      kickoffAt: day(15),
      homeExternalId: '524',
      awayExternalId: '521',
      homeGoals: 3,
      awayGoals: 2,
    },
  ];

  it('proposes a team only after enough exact agreements on instant and score', () => {
    const c = proposeTeamCandidates(observed, history, 3);
    expect(c).toContainEqual(
      expect.objectContaining({ externalId: '524', teamId: 'psg' }),
    );
    // 516 and 523 appear once only: below the threshold, no proposal.
    expect(c.find((x) => x.externalId === '516')).toBeUndefined();
  });

  it('never proposes on a differing score or kickoff instant', () => {
    const wrongScore = observed.map((o) => ({
      ...o,
      homeGoals: o.homeGoals + 1,
    }));
    expect(proposeTeamCandidates(wrongScore, history, 1)).toEqual([]);
    const shifted = observed.map((o) => ({
      ...o,
      kickoffAt: o.kickoffAt + 60_000,
    }));
    expect(proposeTeamCandidates(shifted, history, 1)).toEqual([]);
  });

  it('ignores an ambiguous slot (two stored matches share instant and score)', () => {
    const ambiguous = [...history, stored(1, 'psg2', 'om', 2, 0)];
    const c = proposeTeamCandidates(observed, ambiguous, 1);
    // Day 1 no longer votes: only days 8 and 15 agree for 524.
    expect(c).toContainEqual({
      externalId: '524',
      teamId: 'psg',
      agreeingMatches: 2,
    });
    expect(c.find((x) => x.externalId === '516')).toBeUndefined();
  });

  it('proposes nothing when one provider id agrees with two different teams', () => {
    const conflicting = [
      stored(1, 'psg', 'om', 2, 0),
      stored(8, 'ol', 'other', 1, 1),
    ];
    const c = proposeTeamCandidates(observed.slice(0, 2), conflicting, 1);
    expect(c.find((x) => x.externalId === '524')).toBeUndefined();
  });
});
