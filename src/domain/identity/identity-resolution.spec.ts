import { MappingId, ProviderId, TeamId } from '../shared/ids';
import { instantFromEpochMs } from '../shared/instant';
import {
  AliasEntry,
  buildScopeKey,
  IdentityObservation,
  normalizeName,
  ProviderMapping,
  resolveIdentity,
} from './identity-resolution';

const provider = 'provider-csv' as ProviderId;
const psg = 'team-psg' as TeamId;
const other = 'team-other' as TeamId;

const day = (d: number) => instantFromEpochMs(Date.UTC(2025, 2, d));

const mapping = (over: Partial<ProviderMapping> = {}): ProviderMapping => ({
  id: 'map-1' as MappingId,
  providerId: provider,
  entityType: 'TEAM',
  externalId: 'Paris SG',
  internalId: psg,
  validFrom: day(1),
  validTo: null,
  ...over,
});

const observation = (
  over: Partial<IdentityObservation> = {},
): IdentityObservation => ({
  providerId: provider,
  entityType: 'TEAM',
  externalId: 'Paris SG',
  observedName: 'Paris SG',
  scope: { season: '2024-2025', competition: 'L1' },
  at: day(10),
  ...over,
});

const alias = (normalizedAlias: string, internalId = psg): AliasEntry => ({
  entityType: 'TEAM',
  internalId,
  normalizedAlias,
});

describe('normalizeName', () => {
  it('is case, accent, punctuation and whitespace insensitive', () => {
    expect(normalizeName('  Paris  Saint-Germain ')).toBe(
      'paris saint germain',
    );
    expect(normalizeName('Atlético  Madrid')).toBe('atletico madrid');
  });

  it('does not make different names equal', () => {
    expect(normalizeName('Paris SG')).not.toBe(
      normalizeName('Paris Saint-Germain'),
    );
  });
});

describe('buildScopeKey', () => {
  it('is deterministic whatever the key order', () => {
    expect(buildScopeKey({ season: '2024-2025', competition: 'L1' })).toBe(
      'competition=L1;season=2024-2025',
    );
    expect(buildScopeKey({ competition: 'L1', season: '2024-2025' })).toBe(
      'competition=L1;season=2024-2025',
    );
  });

  it('is an empty string, never null, for an empty scope', () => {
    expect(buildScopeKey({})).toBe('');
  });
});

describe('resolveIdentity', () => {
  it('resolves on an exact valid mapping', () => {
    expect(resolveIdentity(observation(), [mapping()], [])).toEqual({
      status: 'RESOLVED',
      mappingId: 'map-1',
      internalId: psg,
    });
  });

  it('queues an unknown name instead of matching approximately', () => {
    const out = resolveIdentity(
      observation({
        externalId: 'Paris Saint-Germain',
        observedName: 'Paris Saint-Germain',
      }),
      [mapping()],
      [alias('paris sg')],
    );
    expect(out.status).toBe('QUEUED');
    if (out.status !== 'QUEUED') return;
    expect(out.entry.candidates).toEqual([]);
    expect(out.entry.scopeKey).toBe('competition=L1;season=2024-2025');
  });

  it('queues an unknown alias with no mapping at all', () => {
    const out = resolveIdentity(observation(), [], []);
    expect(out).toMatchObject({
      status: 'QUEUED',
      entry: { externalId: 'Paris SG', candidates: [] },
    });
  });

  it('proposes an exact normalized alias as a candidate but still queues', () => {
    const out = resolveIdentity(observation(), [], [alias('paris sg')]);
    expect(out.status).toBe('QUEUED');
    expect(out.status === 'QUEUED' && out.entry.candidates).toEqual([psg]);
  });

  it('lists several alias candidates sorted and de-duplicated', () => {
    const out = resolveIdentity(
      observation(),
      [],
      [
        alias('paris sg', other),
        alias('paris sg', psg),
        alias('paris sg', psg),
      ],
    );
    expect(out.status === 'QUEUED' && out.entry.candidates).toEqual([
      other,
      psg,
    ]);
  });

  it('ignores aliases of another entity type', () => {
    const out = resolveIdentity(
      observation(),
      [],
      [{ ...alias('paris sg'), entityType: 'COMPETITION' }],
    );
    expect(out.status === 'QUEUED' && out.entry.candidates).toEqual([]);
  });

  it('queues when the mapping is not yet valid', () => {
    expect(
      resolveIdentity(
        observation({ at: day(1) }),
        [mapping({ validFrom: day(5) })],
        [],
      ).status,
    ).toBe('QUEUED');
  });

  it('queues when the mapping has expired; validTo is exclusive', () => {
    const expired = mapping({ validTo: day(10) });
    expect(
      resolveIdentity(observation({ at: day(10) }), [expired], []).status,
    ).toBe('QUEUED');
    expect(
      resolveIdentity(observation({ at: day(9) }), [expired], []).status,
    ).toBe('RESOLVED');
  });

  it('does not use a mapping of another provider or entity type', () => {
    expect(
      resolveIdentity(
        observation(),
        [
          mapping({ providerId: 'other-provider' as ProviderId }),
          mapping({ entityType: 'COMPETITION' }),
        ],
        [],
      ).status,
    ).toBe('QUEUED');
  });

  it('queues rather than guessing when two mappings overlap', () => {
    expect(
      resolveIdentity(
        observation(),
        [mapping(), mapping({ id: 'map-2' as MappingId, internalId: other })],
        [],
      ).status,
    ).toBe('QUEUED');
  });

  it('is deterministic and independent of input order', () => {
    const aliases = [alias('paris sg', other), alias('paris sg', psg)];
    const a = resolveIdentity(observation(), [], aliases);
    const b = resolveIdentity(observation(), [], [...aliases].reverse());
    expect(a).toEqual(b);
  });
});
