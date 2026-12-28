import * as forecaster from '../../src/application/consensus/independent-forecaster';

/** Preloaded in the CLI process: the consensus breaks before its first forecast. */
Object.defineProperty(forecaster, 'createIndependentForecaster', {
  value: () => {
    throw new Error('synthetic consensus failure');
  },
});
