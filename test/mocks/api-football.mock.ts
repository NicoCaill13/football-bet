/**
 * Test double for ApiFootballClient.
 *
 * Must be imported BEFORE the service under test so that the module mock is
 * registered before the real client module is loaded.
 *
 * The constructor is a plain function (not a jest.fn) so that
 * `jest.resetAllMocks()` cannot wipe it, and it returns a proxy that resolves
 * methods from the current `state.impl` at call time. This also covers
 * services that instantiate the client once at construction.
 */
type Impl = Record<string, jest.Mock>;

const defaultImpl = (): Impl => ({
  teams: jest.fn().mockResolvedValue({ response: [] }),
  fixturesSeason: jest.fn().mockResolvedValue({ response: [] }),
  fixtureById: jest.fn().mockResolvedValue(null),
  odds: jest.fn().mockResolvedValue({ response: [] }),
});

const state: { impl: Impl } = { impl: defaultImpl() };

export function setApiFootballMock(partial?: Partial<Impl>) {
  state.impl = { ...defaultImpl(), ...(partial as Impl | undefined) };
}

jest.mock('src/common/api-football.client', () => ({
  ApiFootballClient: function ApiFootballClient() {
    return new Proxy(
      {},
      { get: (_target, prop: string | symbol) => state.impl[prop as string] },
    );
  },
}));
