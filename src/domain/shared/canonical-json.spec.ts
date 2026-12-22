import { canonicalJson } from './canonical-json';

describe('canonicalJson', () => {
  it('sorts keys recursively and drops undefined members', () => {
    expect(
      canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } }),
    ).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}');
  });

  it('uses the shortest round-trip number form', () => {
    expect(canonicalJson([0.1, 1e-10, 0.0019, -0])).toBe(
      '[0.1,1e-10,0.0019,0]',
    );
  });

  it('rejects non-finite numbers and unsupported values', () => {
    expect(() => canonicalJson(Number.NaN)).toThrow(RangeError);
    expect(() => canonicalJson(Infinity)).toThrow(RangeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
  });
});
