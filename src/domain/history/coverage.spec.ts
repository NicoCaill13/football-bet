import {
  classifyCoverage,
  expectedMatchCount,
  HISTORY_COVERAGE,
} from './coverage';

describe('history coverage expectations', () => {
  const cfg = (code: keyof typeof HISTORY_COVERAGE) => {
    const c = HISTORY_COVERAGE[code];
    if (!c) throw new Error(code);
    return c;
  };

  it('declares the five Stage 1 leagues only', () => {
    expect(Object.keys(HISTORY_COVERAGE).sort()).toEqual([
      'BUN',
      'L1',
      'LL',
      'PL',
      'SA',
    ]);
  });

  it('records L1 2019-2020 = 279 (season stopped)', () => {
    expect(expectedMatchCount(cfg('L1'), '2019-2020')).toBe(279);
  });

  it('switches L1 to 18 clubs (306) from 2023-2024', () => {
    expect(expectedMatchCount(cfg('L1'), '2022-2023')).toBe(380);
    expect(expectedMatchCount(cfg('L1'), '2023-2024')).toBe(306);
    expect(expectedMatchCount(cfg('L1'), '2026-2027')).toBe(306);
  });

  it('uses 306 for BUN and 380 for LL, PL, SA', () => {
    expect(expectedMatchCount(cfg('BUN'), '2014-2015')).toBe(306);
    for (const code of ['LL', 'PL', 'SA'] as const) {
      expect(expectedMatchCount(cfg(code), '2019-2020')).toBe(380);
    }
  });

  it('has no expectation before the first rule', () => {
    expect(expectedMatchCount(cfg('PL'), '2013-2014')).toBeNull();
  });

  it('never counts unplayed matches of the current season as missing', () => {
    expect(
      classifyCoverage({ imported: 170, expected: 380, isCurrentSeason: true }),
    ).toBe('IN_PROGRESS');
  });

  it('classifies past seasons', () => {
    expect(
      classifyCoverage({
        imported: 380,
        expected: 380,
        isCurrentSeason: false,
      }),
    ).toBe('COMPLETE');
    expect(
      classifyCoverage({
        imported: 379,
        expected: 380,
        isCurrentSeason: false,
      }),
    ).toBe('PARTIAL');
    expect(
      classifyCoverage({ imported: 381, expected: 380, isCurrentSeason: true }),
    ).toBe('EXCEEDS_EXPECTED');
    expect(
      classifyCoverage({
        imported: 10,
        expected: null,
        isCurrentSeason: false,
      }),
    ).toBe('NO_EXPECTATION');
  });
});
