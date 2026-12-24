import { parseBootstrapReport } from './bootstrap-report-dto';
import { parseComparisonReport } from './comparison-report-dto';

const COMPARISON = {
  version: 'v',
  engineVersion: 'abc',
  configSha256: 'c',
  datasetSha256: 'd',
  selections: [
    {
      horizonMinutes: 10,
      poisson: {
        config: { halfLifeDays: 365, nu: 0.01, promotedTeamPrior: false },
      },
      elo: {
        config: {
          initialRating: 1500,
          k: 20,
          homeAdvantage: 60,
          seasonRegression: 0.2,
        },
      },
      ignored: 'not read back',
    },
  ],
  horizons: [
    {
      horizonMinutes: 10,
      consensus: {
        markets: [
          {
            market: 'BTTS',
            fits: [
              {
                kind: 'INDEPENDENT',
                sources: ['POISSON'],
                weights: { POISSON: 1 },
                calibration: [1, 0],
              },
              {
                kind: 'CONSENSUS',
                sources: [],
                weights: null,
                calibration: null,
              },
            ],
          },
        ],
      },
    },
  ],
};
const ENTRY = {
  matchId: 'm',
  competition: 'L1',
  kickoffAt: 1,
  homeGoals: 2,
  awayGoals: 0,
  probabilities: [0.5, 0.3, 0.2, 0.6, 0.4],
  prudent: [0.4, null, 0.1, 0.5, 0.3],
  successes: 300,
  exclusions: { NO_ELO: 2 },
};
const BOOTSTRAP = {
  version: 'v',
  resultSha256: 'r',
  provenance: { engineVersion: 'abc' },
  predictions: [ENTRY],
};

/** Copy of a report with one field, given by its path, replaced. */
function withField(report: object, path: string, value: unknown): string {
  const copy = JSON.parse(JSON.stringify(report));
  const keys = path.split('.');
  const last = keys.pop()!;
  keys.reduce((o, k) => o[k], copy)[last] = value;
  return JSON.stringify(copy);
}

describe('comparison report DTO', () => {
  it('keeps the fields read back by the bootstrap, and nothing else', () => {
    const dto = parseComparisonReport(JSON.stringify(COMPARISON));
    expect(dto.selections).toEqual([
      {
        horizonMinutes: 10,
        poisson: COMPARISON.selections[0].poisson.config,
        elo: COMPARISON.selections[0].elo.config,
      },
    ]);
    expect(dto.horizons[0].markets).toEqual(
      COMPARISON.horizons[0].consensus.markets,
    );
  });

  it.each([
    [
      'engineVersion',
      undefined,
      'comparison report.engineVersion: expected a string.',
    ],
    ['selections', {}, 'comparison report.selections: expected an array.'],
    [
      'selections.0.elo.config.k',
      '20',
      'comparison report.selections[0].elo.config.k: expected a number.',
    ],
    [
      'horizons.0.consensus.markets.0.fits.0.sources.0',
      'XG',
      'comparison report.horizons[0].consensus.markets[0].fits[0].sources[0]: expected one of POISSON, DIXON_COLES, ELO, MARKET.',
    ],
  ])('refuses an invalid %s', (path, value, message) => {
    expect(() =>
      parseComparisonReport(withField(COMPARISON, path, value)),
    ).toThrow(message);
  });

  it('refuses a truncated file', () => {
    expect(() => parseComparisonReport('{"version":')).toThrow(
      'comparison report: not a valid JSON document.',
    );
  });
});

describe('bootstrap report DTO', () => {
  it('reads the per-match predictions unchanged', () => {
    const dto = parseBootstrapReport(JSON.stringify(BOOTSTRAP));
    expect(dto).toEqual({
      version: 'v',
      engineVersion: 'abc',
      resultSha256: 'r',
      predictions: [ENTRY],
    });
  });

  it.each([
    ['provenance.engineVersion', null, 'expected a string'],
    [
      'predictions',
      undefined,
      'bootstrap report.predictions: expected an array',
    ],
    ['predictions.0.probabilities.1', null, 'predictions[0].probabilities[1]'],
    ['predictions.0.prudent', [0.4], 'outcomes per match, got 1'],
  ])('refuses an invalid %s', (path, value, message) => {
    expect(() =>
      parseBootstrapReport(withField(BOOTSTRAP, path, value)),
    ).toThrow(message);
  });
});
