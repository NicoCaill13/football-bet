import { minimumAcceptableOddsCents, priceAdmissible } from './price-threshold';

describe('price threshold (spec 10.4)', () => {
  it('e = 0.09, P = 0.50 gives 2.18', () => {
    expect(minimumAcceptableOddsCents(0.5, 0.5, 0.09)).toEqual({
      ok: true,
      value: 218n,
    });
  });

  it('spec example: P = 0.52, Plow = 0.50, e = 0.025 gives 2.01 (2.00 cancels the prudent EV)', () => {
    expect(minimumAcceptableOddsCents(0.52, 0.5, 0.025)).toEqual({
      ok: true,
      value: 201n,
    });
    expect(priceAdmissible(2.0, 0.52, 0.5, 0.025)).toBe(false);
    expect(priceAdmissible(2.01, 0.52, 0.5, 0.025)).toBe(true);
  });

  it('uses exact arithmetic at the boundary (C P = 1 + e exactly is admissible)', () => {
    // 2.05 * 0.5 = 1.025 exactly, which a float product might miss.
    expect(priceAdmissible(2.05, 0.5, 0.49, 0.025)).toBe(true);
    expect(priceAdmissible(2.04, 0.5, 0.49, 0.025)).toBe(false);
  });

  it('rejects probabilities outside ]0, 1] and invalid min_ev, before any division', () => {
    expect(minimumAcceptableOddsCents(0, 0.5, 0.025).ok).toBe(false);
    expect(minimumAcceptableOddsCents(0.5, 1.2, 0.025).ok).toBe(false);
    expect(minimumAcceptableOddsCents(0.5, 0.4, -0.1).ok).toBe(false);
    expect(priceAdmissible(2.5, NaN, 0.4, 0.025)).toBe(false);
  });

  it('accepts probabilities written in scientific notation', () => {
    expect(minimumAcceptableOddsCents(1e-7, 1e-7, 0)).toEqual({
      ok: true,
      value: 1_000_000_001n,
    });
  });
});
