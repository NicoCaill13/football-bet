import { API_FOOTBALL_CLUB_LINKS } from './api-football-club-links';

describe('API_FOOTBALL_CLUB_LINKS', () => {
  it('holds each championship in full, without a repeated id', () => {
    const sizes = Object.entries(API_FOOTBALL_CLUB_LINKS).map(
      ([code, clubs]) => [code, Object.keys(clubs).length],
    );
    expect(sizes).toEqual([
      ['L1', 18],
      ['LL', 20],
      ['PL', 20],
      ['SA', 20],
      ['BUN', 18],
    ]);
    const ids = Object.values(API_FOOTBALL_CLUB_LINKS).flatMap((c) =>
      Object.values(c),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });
});
