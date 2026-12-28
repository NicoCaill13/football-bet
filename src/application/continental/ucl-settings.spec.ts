import { UCL_MODEL_SETTINGS } from './ucl-settings';

describe('UCL_MODEL_SETTINGS', () => {
  it('keeps the evaluated leagues, whatever the catalog declares', () => {
    expect(UCL_MODEL_SETTINGS.strengthLeagues).toEqual([
      'L1',
      'LL',
      'PL',
      'SA',
      'BUN',
      'PPL',
      'DED',
    ]);
  });
});
