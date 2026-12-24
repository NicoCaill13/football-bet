import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '.prisma/engine-client';
import { depositNews } from '../../src/application/news/deposit-news';
import { removeNews } from '../../src/application/news/remove-news';
import { reportNews } from '../../src/application/news/report-news';
import { verifyNews } from '../../src/application/news/verify-news';
import { RawDeposit } from '../../src/domain/news/deposit';
import { FileNewsTextStore } from '../../src/infrastructure/news/file-news-text-store';
import { PrismaNewsStore } from '../../src/infrastructure/news/prisma-news-store';
import { createTestClient, truncateAll } from './engine-test-db';

const DAY = 86_400_000;
const TEXT =
  'Été : Élie Dupont est forfait contre Lens. Paul Martin est incertain.';

// Synthetic clubs, players and texts only.
describe('news archive (integration)', () => {
  let prisma: PrismaClient;
  let store: PrismaNewsStore;
  let directory: string;
  let texts: FileNewsTextStore;
  let issuer: string;
  let uncovered: string;
  let kickoff: Date;
  let scheduleVersionId: string;

  const raw = (over: RawDeposit = {}): RawDeposit => ({
    team: issuer,
    url: 'https://club.example/a',
    publishedAt: new Date(Date.now() - 3_600_000).toISOString(),
    language: 'fr',
    source: 'CLUB_STATEMENT',
    rights: 'OWN_NOTE',
    ...over,
  });
  const deposit = async (text = TEXT, options = raw()) => {
    const r = await depositNews({
      store,
      texts,
      raw: options,
      confirmed: true,
      bytes: Buffer.from(text),
    });
    if (!r.ok) throw new Error(r.error.join('; '));
    return r.value;
  };
  const statuses = async () =>
    (await verifyNews({ store, texts })).map((t) => t.status);

  beforeAll(() => {
    prisma = createTestClient();
    store = new PrismaNewsStore(prisma);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    directory = join(await mkdtemp(join(tmpdir(), 'news-')), 'store');
    texts = new FileNewsTextStore(directory);
    const provider = await prisma.provider.create({
      data: { code: 'SYNTHETIC', name: 'Synthetic provider' },
    });
    const collectedAt = new Date(Date.now() - DAY);
    const collection = await prisma.sourceCollection.create({
      data: {
        providerId: provider.id,
        kind: 'API_SYNC',
        status: 'COMPLETED',
        toolVersion: 'test',
        startedAt: collectedAt,
      },
    });
    const artifact = await prisma.sourceArtifact.create({
      data: {
        sha256: 'a'.repeat(64),
        providerId: provider.id,
        mediaType: 'application/json',
        byteSize: 1,
        collectedAt,
        collections: {
          create: {
            collectionId: collection.id,
            collectedAt,
            originalName: 'a.json',
          },
        },
      },
    });
    const competition = await prisma.competition.create({
      data: { code: 'L1', name: 'Synthetic L1', kind: 'DOMESTIC_LEAGUE' },
    });
    const season = await prisma.season.create({
      data: {
        competitionId: competition.id,
        label: '2026-2027',
        startsOn: new Date('2026-07-01'),
        endsOn: new Date('2027-06-30'),
      },
    });
    const team = async (name: string, alias: string) =>
      (
        await prisma.team.create({
          data: {
            name,
            aliases: { create: { alias: name, normalizedAlias: alias } },
          },
        })
      ).id;
    issuer = await team('Northtown FC', 'northtown');
    uncovered = await team('Nowhere FC', 'nowhere');
    const lens = await team('RC Lens', 'lens');
    const match = await prisma.match.create({
      data: {
        seasonId: season.id,
        stageCode: 'REGULAR_SEASON',
        homeTeamId: lens,
        awayTeamId: issuer,
      },
    });
    kickoff = new Date(Date.now() + 2 * DAY);
    const schedule = await prisma.matchScheduleVersion.create({
      data: {
        matchId: match.id,
        version: 1,
        scheduledKickoffAt: kickoff,
        kickoffPrecision: 'EXACT_TIME',
        status: 'SCHEDULED',
        isConfirmed: true,
        isNeutralVenue: false,
        availableAt: collectedAt,
        availabilityQuality: 'OBSERVED',
        sourceArtifactId: artifact.id,
      },
    });
    scheduleVersionId = schedule.id;
  });

  afterEach(() => rm(join(directory, '..'), { recursive: true, force: true }));

  afterAll(async () => {
    await truncateAll(prisma);
    await prisma.$disconnect();
  });

  it('archives the facts with a verifiable quote, without the text, and writes no shared table', async () => {
    const shared = async () => [
      await prisma.sourceArtifact.count(),
      await prisma.sourceCollection.count(),
      await prisma.provider.count(),
      await prisma.identityResolutionQueue.count(),
      await prisma.providerEntityMapping.count(),
      await prisma.teamAlias.count(),
      await prisma.team.count(),
    ];
    const before = await shared();
    const clock = await store.databaseNow();
    const { sha256, events } = await deposit();
    expect(await shared()).toEqual(before);
    expect(events).toHaveLength(2);

    const rows = await prisma.newsEvent.findMany({
      include: { extraction: { include: { document: true } } },
      orderBy: { playerName: 'desc' },
    });
    expect(rows[0]).toMatchObject({
      playerName: 'Élie Dupont',
      status: 'OUT',
      linkOutcome: 'LINKED',
      scheduleVersionId,
      expiresAt: kickoff,
      expiryRule: 'MATCH_KICKOFF',
    });
    // Byte offsets, not character offsets.
    const file = await readFile(join(directory, `${sha256}.txt`));
    // The second quote starts after accented letters.
    expect(
      rows.map((r) => file.subarray(r.evidenceStart, r.evidenceEnd).toString()),
    ).toEqual([
      'Été : Élie Dupont est forfait contre Lens.',
      'Paul Martin est incertain.',
    ]);
    expect(rows[0].extraction.recordedAt.getTime()).toBeGreaterThanOrEqual(
      clock,
    );
    expect(JSON.stringify(rows)).not.toContain('forfait');
    expect((await stat(join(directory, `${sha256}.txt`))).mode & 0o777).toBe(
      0o600,
    );

    expect(
      (
        await deposit(
          TEXT,
          raw({
            publishedAt: rows[0].extraction.document.publishedAt.toISOString(),
          }),
        )
      ).outcome,
    ).toBe('ALREADY_DEPOSITED');
    expect(await prisma.newsEvent.count()).toBe(2);
    await expect(deposit(TEXT, raw({ language: 'en' }))).rejects.toThrow(
      'different metadata',
    );
  });

  it('keeps the same text from another URL as a second deposit of one file', async () => {
    await deposit();
    await deposit(TEXT, raw({ url: 'https://league.example/b' }));
    expect(await prisma.newsDocument.count()).toBe(2);
    expect(await readdir(directory)).toHaveLength(1);
    expect(await statuses()).toEqual(['VERIFIED']);
    const { players, linkedFacts } = await reportNews(store);
    expect(players.map((p) => [p.playerName, p.status])).toEqual(
      expect.arrayContaining([
        ['Élie Dupont', 'OUT'],
        ['Paul Martin', 'DOUBTFUL'],
      ]),
    );
    expect(linkedFacts.tooLate).toBe(0);
  });

  it('expires after seven days for a club without any known match', async () => {
    const options = raw({ team: uncovered });
    const { events } = await deposit('Jean Petit est forfait.', options);
    expect(events[0]).toMatchObject({
      linkOutcome: 'NO_SIGNAL',
      expiryRule: 'DEFAULT_VALIDITY',
      expiresAt: Date.parse(options.publishedAt ?? '') + 7 * DAY,
    });
  });

  it('previews without writing anything until confirmed', async () => {
    const preview = await depositNews({
      store,
      texts,
      raw: raw(),
      bytes: Buffer.from(TEXT),
      confirmed: false,
    });
    expect(preview).toMatchObject({ ok: true, value: { outcome: 'PREVIEW' } });
    expect(preview.ok && preview.value.events).toHaveLength(2);
    expect(await prisma.newsDocument.count()).toBe(0);
    expect((await texts.list()).digests).toEqual([]);
  });

  it('lists club candidates on whole words, without choosing', async () => {
    const named = async (n: string) =>
      (await store.teamsNamed(n)).map((t) => t.name);
    expect(await named('Lens')).toEqual(['RC Lens']);
    expect(await named('Racing Lens')).toEqual(['RC Lens']);
    expect(await named('FC')).toEqual(['Northtown FC', 'Nowhere FC']);
    expect(await named('Lensois')).toEqual([]);
    expect(await named(' ')).toEqual([]);
  });

  it('removes every deposit of the same text with its facts', async () => {
    const { sha256 } = await deposit();
    await deposit(TEXT, raw({ url: 'https://league.example/b' }));
    expect(await store.depositUrls(sha256)).toEqual([
      'https://club.example/a',
      'https://league.example/b',
    ]);
    await removeNews({
      store,
      texts,
      sha256,
      scope: 'TEXT_AND_FACTS',
      reason: 'PRIVACY',
    });
    expect(await prisma.newsDocument.count()).toBe(0);
    expect(await prisma.newsEvent.count()).toBe(0);
  });

  it('archives an unsupported language without any fact', async () => {
    const r = await deposit('Smith fehlt.', raw({ language: 'de' }));
    expect(r).toMatchObject({ status: 'UNSUPPORTED_LANGUAGE', events: [] });
  });

  it('reports missing, altered, restored and foreign files', async () => {
    const options = raw();
    const { sha256 } = await deposit(TEXT, options);
    const path = join(directory, `${sha256}.txt`);
    const original = await readFile(path);

    await writeFile(path, `${TEXT} `);
    expect(await statuses()).toEqual(['ALTERED']);
    await rm(path);
    expect(await verifyNews({ store, texts })).toEqual([
      { name: sha256, status: 'MISSING', unverifiableQuotes: 2 },
    ]);
    // Restored from a backup, byte for byte.
    await writeFile(path, original);
    expect(await statuses()).toEqual(['VERIFIED']);
    // Or deposited again.
    await rm(path);
    await deposit(TEXT, options);
    expect(await statuses()).toEqual(['VERIFIED']);

    await writeFile(join(directory, 'notes.txt'), 'x');
    expect(await statuses()).toEqual(['VERIFIED', 'UNREFERENCED']);
  });

  it('removes the text only, keeps the facts, and says the quotes are unverifiable', async () => {
    const { sha256 } = await deposit();
    const original = await readFile(join(directory, `${sha256}.txt`));
    const remove = () =>
      removeNews({
        store,
        texts,
        sha256,
        scope: 'TEXT_ONLY',
        reason: 'RIGHTS',
      });
    expect(await remove()).toMatchObject({
      ok: true,
      value: { fileDeleted: true },
    });
    expect(await readdir(directory)).toEqual([]);
    expect(await prisma.newsEvent.count()).toBe(2);
    expect(await verifyNews({ store, texts })).toEqual([
      { name: sha256, status: 'REMOVED', unverifiableQuotes: 2 },
    ]);
    await expect(deposit()).rejects.toThrow('was removed');

    // A backup brings the file back: detected, and the same command finishes the removal.
    await writeFile(join(directory, `${sha256}.txt`), original);
    expect(await statuses()).toEqual(['REMOVAL_INCOMPLETE']);
    await remove();
    expect(await statuses()).toEqual(['REMOVED']);
  });

  it('removes the text and every fact, player names and URL included', async () => {
    const { sha256 } = await deposit();
    await deposit(
      'Autre Joueur est forfait.',
      raw({ url: 'https://club.example/c' }),
    );
    const r = await removeNews({
      store,
      texts,
      sha256,
      scope: 'TEXT_AND_FACTS',
      reason: 'PRIVACY',
    });
    expect(r.ok).toBe(true);
    expect(
      (await prisma.newsEvent.findMany()).map((e) => e.playerName),
    ).toEqual(['Autre Joueur']);
    expect(await prisma.newsDocument.count()).toBe(1);
    expect((await statuses()).sort()).toEqual(['REMOVED', 'VERIFIED']);
    expect(
      await removeNews({
        store,
        texts,
        sha256: 'f'.repeat(64),
        scope: 'TEXT_ONLY',
        reason: 'MISTAKE',
      }),
    ).toEqual({ ok: false, error: 'unknown text' });
  });

  it('lets the database reject updates, unrecorded deletes and forged clocks', async () => {
    const { sha256 } = await deposit();
    await expect(
      prisma.newsEvent.updateMany({ data: { status: 'AVAILABLE' } }),
    ).rejects.toThrow('immutable');
    await expect(prisma.newsEvent.deleteMany()).rejects.toThrow(
      'without a recorded removal',
    );
    await prisma.newsRemoval.create({
      data: { sha256, scope: 'TEXT_ONLY', reason: 'RIGHTS' },
    });
    await expect(prisma.newsEvent.deleteMany()).rejects.toThrow(
      'without a recorded removal',
    );
    await expect(prisma.newsRemoval.deleteMany()).rejects.toThrow('immutable');

    const document = await prisma.newsDocument.findFirstOrThrow();
    const forged = await prisma.newsExtraction.create({
      data: {
        documentId: document.id,
        extractorVersion: 'forged',
        status: 'COMPLETED',
        recordedAt: new Date('2020-01-01T00:00:00Z'),
      },
    });
    const kept = await prisma.newsExtraction.findUniqueOrThrow({
      where: { id: forged.id },
    });
    expect(kept.recordedAt.getTime()).toBeGreaterThan(Date.now() - DAY);
  });

  it('leaves no file behind when the database refuses the deposit', async () => {
    const failing = new PrismaNewsStore(prisma);
    jest.spyOn(failing, 'saveDeposit').mockRejectedValue(new Error('down'));
    await expect(
      depositNews({
        store: failing,
        texts,
        raw: raw(),
        confirmed: true,
        bytes: Buffer.from(TEXT),
      }),
    ).rejects.toThrow('down');
    expect(await readdir(directory)).toEqual([]);
  });

  it('refuses a store inside a Git repository, and text that is not UTF-8', async () => {
    const repository = join(directory, '..', randomUUID());
    await mkdir(join(repository, '.git'), { recursive: true });
    expect(() => new FileNewsTextStore(join(repository, 'a/b'))).toThrow(
      'out of Git',
    );
    const r = await depositNews({
      store,
      texts,
      raw: raw(),
      confirmed: true,
      bytes: Buffer.from([0xc3, 0x28]),
    });
    expect(r).toEqual({ ok: false, error: ['the file is not valid UTF-8'] });
  });
});
