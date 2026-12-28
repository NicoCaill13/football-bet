import { OUTPUT_CALIBRATION_VERSION } from '../../domain/consensus/output-calibration';
import { CONSENSUS_INDEPENDENT_SETTINGS as S } from './consensus-settings';

describe('CONSENSUS_INDEPENDENT_SETTINGS', () => {
  it.each([
    ['matchResult', S.matchResult, 3],
    ['overUnder25', S.overUnder25, 2],
    ['btts', S.btts, 2],
  ] as const)('%s is a convex pool with one calibration', (_, pool, k) => {
    const weights = Object.values(pool.weights);
    expect(weights.every((w) => w >= 0)).toBe(true);
    expect(weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(pool.calibration).toHaveLength(k);
  });

  it('keeps Elo out of the goal markets', () => {
    expect(S.overUnder25.weights.ELO).toBeUndefined();
    expect(S.btts.weights.ELO).toBeUndefined();
  });

  it('was fitted with the calibration the engine still applies', () => {
    expect(S.provenance.calibrationVersion).toBe(OUTPUT_CALIBRATION_VERSION);
  });
});
