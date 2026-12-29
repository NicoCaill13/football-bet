import { Instant, MS_PER_MINUTE } from '../../domain/shared/instant';
import {
  AnnouncedFixture,
  OddsTarget,
  PreMatchOddsStore,
} from '../ports/pre-match-odds';
import { collectOdds } from './collect-odds';

const at = (iso: string) => Date.parse(iso) as Instant;
const KICKOFF = at('2027-01-02T15:00:00Z');
const LOCK = (KICKOFF - 5 * MS_PER_MINUTE) as Instant;
const START = at('2027-01-02T08:00:00Z');

const target = (n: number, over: Partial<OddsTarget> = {}): OddsTarget => ({
  matchId: `m${n}`,
  label: `Match ${n}`,
  competitionCode: 'PL',
  homeExternalId: `${n}0`,
  awayExternalId: `${n}1`,
  schedule: {
    scheduledKickoffAt: KICKOFF,
    kickoffPrecision: 'EXACT_TIME',
    status: 'SCHEDULED',
    isConfirmed: true,
  },
  ...over,
});
const announce = (n: number, kickoffAt = KICKOFF): AnnouncedFixture => ({
  externalId: `f${n}`,
  competitionCode: 'PL',
  kickoffAt,
  homeExternalId: `${n}0`,
  awayExternalId: `${n}1`,
});

async function run(input: {
  targets: OddsTarget[];
  announced?: AnnouncedFixture[];
  start?: Instant;
  /** Database clock when the odds are received. */
  receivedAt?: Instant;
  updatedAt?: Instant;
  failAt?: string;
}) {
  const start = input.start ?? START;
  const clock = { now: start };
  const calls: string[] = [];
  const stored: string[] = [];
  const store: PreMatchOddsStore = {
    targets: () => Promise.resolve(input.targets),
    store: ({ matchId }) => {
      stored.push(matchId);
      return Promise.resolve('STORED');
    },
  };
  const result = await collectOdds({
    source: {
      notStarted: (day) => {
        calls.push(day);
        return Promise.resolve(
          input.announced ?? input.targets.map((_, i) => announce(i + 1)),
        );
      },
      odds: async (id, received) => {
        calls.push(id);
        if (id === input.failAt) throw new Error('requests: limit reached');
        clock.now = input.receivedAt ?? start;
        return {
          collectedAt: await received(),
          read: () => ({
            requestPath: '/odds',
            sha256: id,
            byteSize: 1,
            odds: {
              sourceUpdatedAt: input.updatedAt ?? start,
              quotes: [
                { operator: 'BET365', market: 'BTTS' as const, prices: {} },
              ],
              missing: [],
            },
          }),
        };
      },
    },
    store,
    now: () => Promise.resolve(clock.now),
    providerCode: 'API_FOOTBALL',
    toolVersion: 'test',
  });
  return {
    calls,
    stored,
    kinds: result.results.map((r) => r.outcome.kind),
    stoppedBy: result.stoppedBy,
  };
}

describe('collectOdds', () => {
  it('reads one day once, then each match once', async () => {
    const r = await run({ targets: [target(1), target(2)] });
    expect(r.calls).toEqual(['2027-01-02', 'f1', 'f2']);
    expect(r.kinds).toEqual(['STORED', 'STORED']);
  });

  it('makes no call without a match to read', async () => {
    expect((await run({ targets: [] })).calls).toEqual([]);
  });

  it.each([
    ['one millisecond before the lock', LOCK - 1, ['STORED']],
    ['at the lock', LOCK, ['LOCKED']],
    ['after the lock', LOCK + 1, ['LOCKED']],
  ])('checks the lock on reception: %s', async (_, receivedAt, kinds) => {
    const r = await run({
      targets: [target(1)],
      receivedAt: receivedAt as Instant,
    });
    expect(r.kinds).toEqual(kinds);
    expect(r.stored).toHaveLength(kinds[0] === 'STORED' ? 1 : 0);
  });

  it('does not even list a match already locked, postponed or without a time', async () => {
    const { schedule } = target(1);
    const r = await run({
      start: LOCK,
      targets: [
        target(1),
        target(2, { schedule: { ...schedule, status: 'POSTPONED' } }),
        target(3, {
          schedule: { ...schedule, kickoffPrecision: 'DATE_ONLY' },
        }),
      ],
    });
    expect(r.calls).toEqual([]);
    expect(r.kinds).toEqual([]);
  });

  it('skips without a call: other kickoff, not announced, club not linked', async () => {
    const r = await run({
      targets: [target(1), target(2), target(3, { homeExternalId: null })],
      announced: [announce(1, (KICKOFF + MS_PER_MINUTE) as Instant)],
    });
    expect(r.kinds).toEqual([
      'KICKOFF_DISAGREES',
      'NOT_ANNOUNCED',
      'CLUB_NOT_LINKED',
    ]);
    expect(r.calls).toEqual(['2027-01-02']);
  });

  it('never matches a fixture with home and away swapped', async () => {
    const swapped = {
      ...announce(1),
      homeExternalId: '11',
      awayExternalId: '10',
    };
    const r = await run({ targets: [target(1)], announced: [swapped] });
    expect(r.kinds).toEqual(['NOT_ANNOUNCED']);
  });

  it('refuses an update time later than the reading', async () => {
    const r = await run({
      targets: [target(1)],
      updatedAt: (START + 1) as Instant,
    });
    expect(r.kinds).toEqual(['UPDATE_IN_FUTURE']);
    expect(r.stored).toEqual([]);
  });

  it('stops at the first failed call and lists the matches not read', async () => {
    const r = await run({
      targets: [target(1), target(2), target(3)],
      failAt: 'f2',
    });
    expect(r.calls).toEqual(['2027-01-02', 'f1', 'f2']);
    expect(r.kinds).toEqual(['STORED', 'NOT_READ', 'NOT_READ']);
    expect(r.stoppedBy).toContain('limit reached');
  });
});
