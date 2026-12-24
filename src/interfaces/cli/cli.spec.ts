import { positiveInteger } from './cli';

describe('positiveInteger', () => {
  it('reads the option, or its default when absent', () => {
    expect(positiveInteger('--draws', '4', 300)).toBe(4);
    expect(positiveInteger('--draws', undefined, 300)).toBe(300);
  });

  it.each(['abc', '', '0', '-1', '1.5', 'Infinity'])(
    'refuses "%s"',
    (value) => {
      expect(() => positiveInteger('--draws', value, 300)).toThrow(
        `--draws expects a positive integer, got "${value}".`,
      );
    },
  );
});
