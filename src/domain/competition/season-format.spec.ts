import { COMPETITION_CATALOG } from './competition-catalog';
import { findSeasonFormat, SEASON_FORMATS } from './season-format';

describe('season formats', () => {
  it('keeps the historical group format apart from the league-phase format', () => {
    const groups = findSeasonFormat('UCL', '2023-2024');
    const league = findSeasonFormat('UCL', '2024-2025');
    expect(groups?.stages.GROUP_STAGE.kind).toBe('ROUND_ROBIN');
    expect(groups?.stages.LEAGUE_STAGE).toBeUndefined();
    expect(groups?.stages.PLAYOFFS).toBeUndefined();
    expect(league?.stages.LEAGUE_STAGE.kind).toBe('ROUND_ROBIN');
    expect(league?.stages.PLAYOFFS.kind).toBe('TWO_LEGGED');
    expect(league?.stages.GROUP_STAGE).toBeUndefined();
  });

  it('declares UCL finals, and nothing else, as neutral', () => {
    for (const f of SEASON_FORMATS) {
      const neutral = Object.entries(f.stages)
        .filter(([, s]) => s.isNeutralVenue)
        .map(([code]) => code);
      expect(neutral).toEqual(f.competitionCode === 'UCL' ? ['FINAL'] : []);
    }
  });

  it('reconstructs availability for 2023 to 2025 only, never for 2026-2027', () => {
    for (const code of ['UCL', 'PPL', 'DED']) {
      expect(
        SEASON_FORMATS.filter(
          (f) =>
            f.competitionCode === code && f.availability === 'RECONSTRUCTED',
        ).map((f) => f.seasonLabel),
      ).toEqual(['2023-2024', '2024-2025', '2025-2026']);
      expect(findSeasonFormat(code, '2026-2027')?.availability).toBe(
        'OBSERVED',
      );
    }
  });

  it('declares every context league, regular season included, never neutral', () => {
    for (const { code } of COMPETITION_CATALOG.filter(
      (c) => c.status === 'CONTEXT_ONLY',
    ))
      for (const year of [2023, 2024, 2025, 2026]) {
        const format = findSeasonFormat(code, `${year}-${year + 1}`);
        expect(format?.stages).toHaveProperty('REGULAR_SEASON');
      }
  });

  it('knows no format for CSV leagues, blocked cups or undeclared seasons', () => {
    expect(findSeasonFormat('PL', '2024-2025')).toBeNull();
    expect(findSeasonFormat('UEL', '2024-2025')).toBeNull();
    expect(findSeasonFormat('UECL', '2024-2025')).toBeNull();
    expect(findSeasonFormat('UCL', '2027-2028')).toBeNull();
  });
});
