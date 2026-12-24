import { StageFormat } from '../competition/season-format';
import { Instant } from '../shared/instant';
import { firstLegOf, StageMatch } from './first-leg';

const TIE: StageFormat = { kind: 'TWO_LEGGED', isNeutralVenue: false };
const at = (day: number) => Date.UTC(2025, 2, day, 20) as Instant;
const leg = (
  homeTeamId: string,
  awayTeamId: string,
  day: number,
  result: StageMatch['result'] = null,
): StageMatch => ({
  homeTeamId,
  awayTeamId,
  scheduledKickoffAt: at(day),
  result,
});

describe('firstLegOf', () => {
  const first = leg('A', 'B', 4, { homeGoals: 2, awayGoals: 1 });
  const second = leg('B', 'A', 12);

  it('inverts home and away for the return match', () => {
    expect(firstLegOf(second, TIE, [first, second])).toEqual({
      status: 'KNOWN',
      score: { homeGoals: 1, awayGoals: 2 },
    });
  });

  it('never treats the return as the first leg of the first leg', () => {
    expect(firstLegOf(first, TIE, [first, second]).status).toBe('NOT_A_RETURN');
  });

  it('reports an unknown first-leg result instead of assuming 0-0', () => {
    expect(firstLegOf(second, TIE, [leg('A', 'B', 4)]).status).toBe(
      'RESULT_UNKNOWN',
    );
  });

  it('ignores reverse fixtures of a group phase and single matches', () => {
    for (const kind of ['ROUND_ROBIN', 'SINGLE_MATCH'] as const) {
      expect(
        firstLegOf(second, { kind, isNeutralVenue: false }, [first]).status,
      ).toBe('NOT_A_RETURN');
    }
  });
});
