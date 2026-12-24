import { MarketProbabilities } from '../../domain/model/score-matrix';
import { ConsensusRow, evaluateConsensus } from './consensus-evaluation';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const full = (
  h: number,
  d: number,
  over: number,
  yes: number,
): MarketProbabilities => ({
  homeWin: h,
  draw: d,
  awayWin: 1 - h - d,
  over25: over,
  under25: 1 - over,
  bttsYes: yes,
  bttsNo: 1 - yes,
});

/**
 * Synthetic seasons: the market knows the true 1X2 probability, the goal models see a blurred
 * version, Elo is uninformative. Goals are drawn so that 1X2, O/U and BTTS outcomes are coherent.
 */
function rows(
  n: number,
  withMarket = (i: number) => i % 10 !== 0,
): ConsensusRow[] {
  const r = rng(11);
  const out: ConsensusRow[] = [];
  for (let i = 0; i < n; i++) {
    const h = 0.25 + 0.4 * r();
    const truth = [h, 0.27, 1 - h - 0.27];
    const u = r();
    const outcome = u < truth[0] ? 0 : u < truth[0] + truth[1] ? 1 : 2;
    const pOver = 0.35 + 0.3 * r();
    const goals = r() < pOver ? 2 : 1;
    const pYes = 0.4 + 0.2 * r();
    const [hg, ag] =
      outcome === 0
        ? [goals + 1, goals - 1]
        : outcome === 1
          ? [goals, goals]
          : [goals - 1, goals + 1];
    const blur = 0.5 * h + 0.5 * 0.45;
    out.push({
      id: `m${String(i).padStart(5, '0')}`,
      competition: i % 2 ? 'L1' : 'PL',
      split: i < n / 2 ? 'VALIDATION' : 'TEST',
      block: `w${Math.floor(i / 20)}`,
      homeGoals: hg,
      awayGoals: ag,
      poisson: full(blur, 0.26, 0.5 * pOver + 0.25, pYes),
      dixonColes: full(blur, 0.27, 0.5 * pOver + 0.25, pYes),
      elo: { homeWin: 0.45, draw: 0.27, awayWin: 0.28 },
      marketMatchResult: withMarket(i) ? truth : null,
      marketOverUnder25: withMarket(i) ? [pOver, 1 - pOver] : null,
    });
  }
  return out;
}

describe('evaluateConsensus', () => {
  const { report, predictions } = evaluateConsensus(rows(6000));
  const mr = report.markets.find((m) => m.market === 'MATCH_RESULT')!;

  it('learns non-negative weights summing to one; the informed market dominates', () => {
    const consensus = mr.fits.find((f) => f.kind === 'CONSENSUS')!;
    const w = consensus.weights!;
    expect(Object.values(w).every((x) => x >= 0)).toBe(true);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(w.MARKET).toBeGreaterThan(0.8);
    expect(mr.fits.find((f) => f.kind === 'INDEPENDENT')!.sources).toEqual([
      'POISSON',
      'DIXON_COLES',
      'ELO',
    ]);
  });

  it('never substitutes a missing quote: market variants only on the with-market subset', () => {
    expect(mr.testCount.independent).toBe(3000);
    expect(mr.testCount.withMarket).toBe(2700);
    expect(mr.overall.CONSENSUS_CALIBRATED!.count).toBe(2700);
    expect(mr.overall.INDEPENDENT_CALIBRATED!.count).toBe(3000);
    const withoutQuote = predictions.get('m03000')!;
    expect(withoutQuote.consensus).toBeNull();
    expect(withoutQuote.independent).not.toBeNull();
  });

  it('every weight and calibration fit converges on these data', () => {
    for (const m of report.markets)
      for (const f of m.fits)
        if (!(m.market === 'BTTS' && f.kind === 'CONSENSUS'))
          expect(f.error).toBeNull();
  });

  it('Elo joins 1X2 only; BTTS has no consensus (no odds) and is reported as such', () => {
    const ou = report.markets.find((m) => m.market === 'OVER_UNDER_2_5')!;
    expect(ou.fits.find((f) => f.kind === 'INDEPENDENT')!.sources).toEqual([
      'POISSON',
      'DIXON_COLES',
    ]);
    const btts = report.markets.find((m) => m.market === 'BTTS')!;
    expect(btts.fits.find((f) => f.kind === 'CONSENSUS')!.error).toBe(
      'NO_MARKET_ODDS',
    );
    expect(btts.testCount.withMarket).toBe(0);
  });

  it('the consensus beats the blurred models on test, and archives test seasons only', () => {
    expect(
      mr.paired['CONSENSUS_CALIBRATED-POISSON'].meanDifference!,
    ).toBeLessThan(0);
    expect(predictions.has('m00000')).toBe(false);
    const p = predictions.get('m03001')!.consensus!;
    expect(p.homeWin + p.draw + p.awayWin).toBeCloseTo(1, 12);
    expect(p.bttsYes).toBe(predictions.get('m03001')!.independent!.bttsYes);
  });

  it('reports reliability curves and calibration errors per variant', () => {
    expect(mr.reliability.POISSON!.reduce((s, b) => s + b.count, 0)).toBe(
      3 * 3000,
    );
    expect(mr.expectedCalibrationError.CONSENSUS_CALIBRATED).not.toBeNull();
  });

  it('weights converge with collinear members (Poisson = Dixon-Coles), and market variants do not need the independent fit', () => {
    const collinear = rows(2000).map((r) => ({ ...r, dixonColes: r.poisson }));
    const out = evaluateConsensus(collinear).report;
    for (const m of out.markets)
      for (const f of m.fits)
        if (!(m.market === 'BTTS' && f.kind === 'CONSENSUS'))
          expect(f.error).toBeNull();
    const m = out.markets.find((x) => x.market === 'MATCH_RESULT')!;
    expect(m.testCount.withMarket).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    expect(evaluateConsensus(rows(2000)).report).toEqual(
      evaluateConsensus(rows(2000)).report,
    );
  });
});
