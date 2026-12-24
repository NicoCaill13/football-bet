import { tally } from './tally';

describe('tally', () => {
  it('starts missing keys at zero and accumulates', () => {
    const counts: Record<string, number> = { b: 1 };
    tally(counts, 'a');
    tally(counts, 'a');
    tally(counts, 'b', 3);
    expect(counts).toEqual({ a: 2, b: 4 });
  });
});
