import { decideMatch, OutcomeCandidate } from './fixed-unit';

const outcome = (o: Partial<OutcomeCandidate>): OutcomeCandidate => ({
  market: 'MATCH_RESULT',
  outcome: 'HOME_WIN',
  probability: 0.52,
  prudentProbability: 0.5,
  offers: {},
  won: true,
  ...o,
});

describe('decideMatch (FIXED_UNIT)', () => {
  it('spec example: best admissible offer is 2.12 among 2.00 / 2.04 / 2.08 / 2.12', () => {
    const d = decideMatch(
      [outcome({ offers: { A: 2.0, B: 2.04, C: 2.08, D: 2.12 } })],
      0.025,
    );
    expect(d).toMatchObject({
      kind: 'BET',
      selection: {
        operator: 'D',
        odds: 2.12,
        minimumAcceptableOdds: 2.01,
        net: 1.12,
      },
    });
  });

  it('one bet per match: keeps the highest prudent EV, net -1 when lost', () => {
    const d = decideMatch(
      [
        outcome({ offers: { A: 2.1 } }),
        outcome({
          outcome: 'OVER',
          market: 'OVER_UNDER_2_5',
          probability: 0.6,
          prudentProbability: 0.58,
          offers: { A: 1.9 },
          won: false,
        }),
      ],
      0.025,
    );
    // Prudent EVs: 2.1 * 0.5 - 1 = 0.05 vs 1.9 * 0.58 - 1 = 0.102.
    expect(d).toMatchObject({
      kind: 'BET',
      selection: { outcome: 'OVER', net: -1 },
    });
  });

  it('no admissible price is a valid NO_BET; a missing prudent quantile is a SKIP', () => {
    expect(decideMatch([outcome({ offers: { A: 1.95 } })], 0.025)).toEqual({
      kind: 'NO_BET',
    });
    expect(decideMatch([outcome({ offers: {} })], 0.025)).toEqual({
      kind: 'NO_BET',
    });
    expect(
      decideMatch(
        [outcome({ prudentProbability: null, offers: { A: 3 } })],
        0.025,
      ),
    ).toEqual({ kind: 'SKIP', reason: 'PRUDENT_PROBABILITY_MISSING' });
  });
});
