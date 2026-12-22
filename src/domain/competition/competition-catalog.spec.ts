import { COMPETITION_CATALOG } from './competition-catalog';

describe('COMPETITION_CATALOG', () => {
  it('declares the eight V1.0 competitions with unique codes', () => {
    const codes = COMPETITION_CATALOG.map((c) => c.code);
    expect(new Set(codes).size).toBe(8);
    expect([...codes].sort()).toEqual([
      'BUN',
      'L1',
      'LL',
      'PL',
      'SA',
      'UCL',
      'UECL',
      'UEL',
    ]);
  });

  it('marks the three UEFA competitions as declared without source', () => {
    const noSource = COMPETITION_CATALOG.filter(
      (c) => c.status === 'DECLARED_NO_SOURCE',
    );
    expect(noSource.map((c) => c.code).sort()).toEqual(['UCL', 'UECL', 'UEL']);
  });

  it('activates the five domestic leagues only', () => {
    const enabled = COMPETITION_CATALOG.filter((c) => c.status === 'ACTIVE');
    expect(enabled.map((c) => c.code).sort()).toEqual([
      'BUN',
      'L1',
      'LL',
      'PL',
      'SA',
    ]);
    expect(enabled.every((c) => c.kind === 'DOMESTIC_LEAGUE')).toBe(true);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(COMPETITION_CATALOG)).toBe(true);
  });
});
