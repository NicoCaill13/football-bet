import { mapDetails } from './details-mapper';

const card = (
  team: number,
  player: number | null,
  elapsed: number,
  detail: string,
) => ({
  type: 'Card',
  detail,
  team: { id: team },
  player: { id: player },
  time: { elapsed, extra: null },
});
const sub = {
  type: 'subst',
  detail: 'Substitution 1',
  team: { id: 1 },
  time: { elapsed: 60 },
};
const stats = (id: number, xg: unknown, reds: unknown) => ({
  team: { id },
  statistics: [
    { type: 'Red Cards', value: reds },
    { type: 'expected_goals', value: xg },
  ],
});
const content = (changes: object = {}, status = 'FT') => ({
  collectedAt: '2026-12-28T08:00:00.000Z',
  item: {
    fixture: { id: 7, status: { short: status } },
    teams: { home: { id: 1 }, away: { id: 2 } },
    events: [sub],
    // Away first: sides come from the team ids, never from the order.
    statistics: [stats(2, '0.40', null), stats(1, '1.25', null)],
    ...changes,
  },
});

describe('mapDetails', () => {
  it('reads xG by team, and no red card as known', () => {
    expect(mapDetails(content())).toMatchObject({
      externalMatchId: '7',
      expectedGoals: { home: 1.25, away: 0.4 },
      dismissals: { home: null, away: null },
      gaps: [],
    });
  });

  it('keeps a true zero, and never turns a missing value into one', () => {
    const xg = (value: unknown) =>
      mapDetails(
        content({ statistics: [stats(1, value, 0), stats(2, '1.1', 0)] }),
      );
    expect(xg('0').expectedGoals).toEqual({ home: 0, away: 1.1 });
    for (const missing of [null, undefined, '', 'N/A', '-1', true]) {
      expect(xg(missing).expectedGoals).toBeNull();
      expect(xg(missing).gaps).toEqual(['NO_TEAM_XG']);
    }
  });

  it('keeps the first red card of each team, counted once per player', () => {
    const reds = mapDetails(
      content({
        events: [
          card(1, 10, 80, 'Red Card'),
          card(1, 11, 35, 'Second Yellow card'),
          card(1, 11, 35, 'Red Card'),
          card(1, 12, 5, 'Yellow Card'),
          card(2, 20, 90, 'Red Card'),
        ],
        statistics: [stats(1, '1', 2), stats(2, '1', 1)],
      }),
    );
    expect(reds.dismissals).toEqual({ home: 35, away: 90 });
  });

  it('says "not known" when events are absent or contradict the statistics', () => {
    const gaps = (changes: object) => {
      const d = mapDetails(content(changes));
      expect(d.dismissals).toBeNull();
      return d.gaps;
    };
    expect(gaps({ events: [] })).toEqual(['NO_CARD_DATA']);
    expect(gaps({ statistics: [] })).toEqual(['NO_TEAM_XG', 'NO_CARD_DATA']);
    expect(gaps({ events: [card(1, 10, 80, 'Red Card')] })).toEqual([
      'RED_CARDS_DISAGREE',
    ]);
  });

  it.each(['AET', 'PEN', 'ABD', 'AWD'])(
    'stores nothing from a %s match',
    (s) => {
      expect(mapDetails(content({}, s))).toMatchObject({
        expectedGoals: null,
        dismissals: null,
        gaps: ['NOT_FINISHED_IN_90_MINUTES'],
      });
    },
  );

  it('refuses a match in play or a file without its collection date', () => {
    expect(() => mapDetails(content({}, '2H'))).toThrow('finished');
    expect(() => mapDetails({ ...content(), collectedAt: undefined })).toThrow(
      'finished',
    );
  });
});
