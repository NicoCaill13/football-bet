import { MarketQuote } from '../ports/market-data-source';
import { runFixedUnit, SimulationEntry } from './run-fixed-unit';

const entry = (
  id: string,
  over: Partial<SimulationEntry> = {},
): SimulationEntry => ({
  matchId: id,
  competition: 'L1',
  kickoffAt: Date.UTC(2024, 0, 6, 15),
  homeGoals: 2,
  awayGoals: 1,
  probabilities: [0.52, 0.26, 0.22, 0.5, 0.5],
  prudent: [0.5, 0.24, 0.2, 0.48, 0.48],
  ...over,
});
const quote = (
  operator: string,
  market: MarketQuote['market'],
  prices: Record<string, number>,
  phase = 'PRE_CLOSING',
): MarketQuote => ({ operator, market, phase, prices });

describe('runFixedUnit', () => {
  const quotes = new Map<string, MarketQuote[]>([
    [
      'win',
      [
        quote('BET365', 'MATCH_RESULT', {
          HOME_WIN: 2.12,
          DRAW: 3.4,
          AWAY_WIN: 4,
        }),
        quote('PINNACLE', 'MATCH_RESULT', {
          HOME_WIN: 2.08,
          DRAW: 3.5,
          AWAY_WIN: 4.1,
        }),
      ],
    ],
    [
      'loss',
      [
        quote('BET365', 'MATCH_RESULT', {
          HOME_WIN: 2.2,
          DRAW: 3.3,
          AWAY_WIN: 3.9,
        }),
      ],
    ],
    [
      'average-only',
      [
        quote('MARKET_AVERAGE', 'MATCH_RESULT', {
          HOME_WIN: 2.5,
          DRAW: 3.3,
          AWAY_WIN: 3.9,
        }),
      ],
    ],
    [
      'closing-only',
      [
        quote(
          'BET365',
          'MATCH_RESULT',
          { HOME_WIN: 2.5, DRAW: 3.3, AWAY_WIN: 3.9 },
          'CLOSING',
        ),
      ],
    ],
  ]);
  const report = runFixedUnit(
    [
      entry('win'),
      entry('loss', { homeGoals: 0 }),
      entry('average-only'),
      entry('closing-only'),
      entry('skip', {
        prudent: [null, null, null, null, null],
        successes: 200,
        exclusions: { NEFF_BELOW_MIN: 100 },
      }),
    ],
    new Map([
      ...quotes,
      [
        'skip',
        [
          quote('BET365', 'MATCH_RESULT', {
            HOME_WIN: 3,
            DRAW: 3,
            AWAY_WIN: 3,
          }),
        ],
      ],
    ]),
  );

  it('one unit per selection: net = odds - 1 or -1, ROI = net / bets', () => {
    expect(report.overall).toMatchObject({
      matches: 5,
      bets: 2,
      wins: 1,
      noBet: 2,
      skipped: 1,
      staked: 2,
    });
    expect(report.overall.net).toBeCloseTo(1.12 - 1, 12);
    expect(report.overall.roi).toBeCloseTo(0.06, 12);
  });

  it('traces every SKIP with its bootstrap successes and exclusion causes', () => {
    expect(report.skippedMatches).toEqual([
      {
        matchId: 'skip',
        competition: 'L1',
        kickoffAt: Date.UTC(2024, 0, 6, 15),
        successes: 200,
        exclusions: { NEFF_BELOW_MIN: 100 },
      },
    ]);
  });

  it('only real operators at the decision phase are offers; the best offer is kept', () => {
    const win = report.selections.find((s) => s.matchId === 'win')!;
    expect(win).toMatchObject({
      operator: 'BET365',
      odds: 2.12,
      outcome: 'HOME_WIN',
    });
    expect(report.selections.map((s) => s.matchId)).toEqual(['loss', 'win']);
  });

  it('reports by competition and market, with the exact decision trail', () => {
    expect(report.byCompetition.L1.bets).toBe(2);
    expect(report.byMarket.MATCH_RESULT.bets).toBe(2);
    expect(report.byMarket.OVER_UNDER_2_5.bets).toBe(0);
    expect(report.byMarket.OVER_UNDER_2_5.roi).toBeNull();
  });
});
