import {
  assertForecastable,
  COMPETITION_CATALOG,
  CompetitionNotForecastableError,
} from './competition-catalog';

const CONTEXT = [
  'PPL',
  'DED',
  'BEL',
  'TUR',
  'GRE',
  'AUT',
  'NOR',
  'UKR',
  'CZE',
  'AZE',
  'SVK',
];

describe('COMPETITION_CATALOG', () => {
  it('declares the eight V1.0 competitions with unique codes', () => {
    const all = COMPETITION_CATALOG.map((c) => c.code);
    expect(new Set(all).size).toBe(all.length);
    const codes = COMPETITION_CATALOG.filter(
      (c) => c.status !== 'CONTEXT_ONLY',
    ).map((c) => c.code);
    expect(codes).toHaveLength(8);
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

  it('keeps UEL and UECL out of every pipeline', () => {
    const outOfPipeline = COMPETITION_CATALOG.filter(
      (c) => c.status === 'DECLARED_OUT_OF_PIPELINE',
    );
    expect(outOfPipeline.map((c) => c.code).sort()).toEqual(['UECL', 'UEL']);
  });

  it('includes the five domestic leagues only in the Stage 1 pipeline', () => {
    const enabled = COMPETITION_CATALOG.filter(
      (c) => c.status === 'IN_PIPELINE',
    );
    expect(enabled.map((c) => c.code).sort()).toEqual([
      'BUN',
      'L1',
      'LL',
      'PL',
      'SA',
    ]);
    expect(enabled.every((c) => c.kind === 'DOMESTIC_LEAGUE')).toBe(true);
  });

  it('declares the leagues of the other UCL clubs as context only', () => {
    expect(
      COMPETITION_CATALOG.filter((c) => c.status === 'CONTEXT_ONLY').map(
        (c) => c.code,
      ),
    ).toEqual([...CONTEXT]);
  });

  it.each([...CONTEXT, 'UCL', 'UEL', 'UECL', 'XX'])(
    'refuses any forecast run on %s',
    (code) => {
      expect(() => assertForecastable(['L1', code])).toThrow(
        CompetitionNotForecastableError,
      );
    },
  );

  it('opens the continental run to UCL alone', () => {
    const open = (code: string) => () =>
      assertForecastable([code], 'CONTINENTAL_PIPELINE');
    expect(open('UCL')).not.toThrow();
    for (const code of ['UEL', 'UECL', 'PPL', 'DED', 'L1']) {
      expect(open(code)).toThrow(CompetitionNotForecastableError);
    }
  });

  it('accepts the five domestic leagues', () => {
    expect(() =>
      assertForecastable(['L1', 'LL', 'PL', 'SA', 'BUN']),
    ).not.toThrow();
  });

  it('is frozen', () => {
    expect(Object.isFrozen(COMPETITION_CATALOG)).toBe(true);
  });
});
