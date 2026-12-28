import { mapCalendar } from './calendar-source';

const item = (id: number, short: string, changes: object = {}) => ({
  fixture: { id, date: '2024-01-06T15:00:00+00:00', status: { short } },
  league: { id: 45, season: 2023, round: '3rd Round' },
  teams: { home: { id: 1 }, away: { id: 2 } },
  goals: { home: 4, away: 0 },
  ...changes,
});
const expected = { league: '45', season: 2023 };

describe('mapCalendar', () => {
  it('keeps the date and the clubs of played matches, never the score', () => {
    expect(mapCalendar([item(7, 'PEN')], expected)).toEqual([
      {
        externalId: '7',
        kickoffAt: Date.parse('2024-01-06T15:00:00Z'),
        teamExternalIds: ['1', '2'],
      },
    ]);
  });

  it('counts an abandoned match, not an awarded nor an unfinished one', () => {
    const played = mapCalendar(
      ['ABD', 'AWD', 'WO', '2H', 'NS'].map((s, i) => item(i, s)),
      expected,
    );
    expect(played.map((f) => f.externalId)).toEqual(['0']);
  });

  it.each([
    ['another competition', { league: { id: 46, season: 2023 } }],
    ['another season', { league: { id: 45, season: 2022 } }],
    ['no club', { teams: { home: { id: 1 } } }],
  ])('stops on %s: the calendar would have a gap', (_, changes) => {
    expect(() => mapCalendar([item(7, 'FT', changes)], expected)).toThrow(
      'Unreadable fixture 7',
    );
  });
});
