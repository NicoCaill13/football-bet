import { PrismaClient } from '.prisma/engine-client';
import {
  Evidence,
  ExtractionStatus,
  IssuerContext,
  NewEvent,
  NewsStore,
  RemovalReason,
  RemovalScope,
  StoredFact,
} from '../../application/news/ports';
import { normalizeName } from '../../domain/identity/identity-resolution';
import { Deposit } from '../../domain/news/deposit';
import { MatchId, TeamId } from '../../domain/shared/ids';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';

const ms = (d: Date): Instant => instantFromEpochMs(d.getTime());

export class PrismaNewsStore implements NewsStore {
  constructor(private readonly prisma: PrismaClient) {}

  async databaseNow(): Promise<Instant> {
    const [{ now }] = await this.prisma.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS "now"`;
    return ms(now);
  }

  async teamsNamed(name: string): Promise<{ id: string; name: string }[]> {
    const wanted = ` ${normalizeName(name)} `;
    if (wanted.trim() === '') return [];
    const teams = await this.prisma.team.findMany({
      include: { aliases: true },
      orderBy: { name: 'asc' },
    });
    return teams
      .filter((t) =>
        [normalizeName(t.name), ...t.aliases.map((a) => a.normalizedAlias)]
          .filter((known) => known !== '')
          .some(
            (known) =>
              ` ${known} `.includes(wanted) || wanted.includes(` ${known} `),
          ),
      )
      .map((t) => ({ id: t.id, name: t.name }));
  }

  async depositUrls(sha256: string): Promise<string[]> {
    const rows = await this.prisma.newsDocument.findMany({
      where: { sha256 },
      select: { sourceUrl: true },
      orderBy: { sourceUrl: 'asc' },
    });
    return rows.map((r) => r.sourceUrl);
  }

  async issuerContext(
    teamId: TeamId,
    after: Instant,
  ): Promise<IssuerContext | null> {
    const names = {
      select: { name: true, aliases: { select: { normalizedAlias: true } } },
    };
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      ...names,
    });
    if (!team) return null;
    const rows = await this.prisma.match.findMany({
      where: { OR: [{ homeTeamId: teamId }, { awayTeamId: teamId }] },
      select: {
        id: true,
        homeTeamId: true,
        homeTeam: names,
        awayTeam: names,
        scheduleVersions: { orderBy: { version: 'desc' }, take: 1 },
      },
    });
    const namesOf = (t: typeof team): string[] => [
      ...new Set([
        normalizeName(t.name),
        ...t.aliases.map((a) => a.normalizedAlias),
      ]),
    ];
    return {
      names: namesOf(team),
      matches: rows.flatMap((m) => {
        const s = m.scheduleVersions[0];
        if (!s || s.status !== 'SCHEDULED' || ms(s.scheduledKickoffAt) <= after)
          return [];
        return [
          {
            matchId: m.id as MatchId,
            scheduleVersionId: s.id,
            kickoffAt: ms(s.scheduledKickoffAt),
            kickoffPrecision: s.kickoffPrecision,
            opponentNames: namesOf(
              m.homeTeamId === teamId ? m.awayTeam : m.homeTeam,
            ),
          },
        ];
      }),
    };
  }

  async findDeposit(
    sha256: string,
    issuerTeamId: TeamId,
    sourceUrl: string,
  ): Promise<Deposit | null> {
    const d = await this.prisma.newsDocument.findUnique({
      where: {
        sha256_issuerTeamId_sourceUrl: { sha256, issuerTeamId, sourceUrl },
      },
    });
    return (
      d && {
        issuerTeamId,
        sourceUrl,
        publishedAt: ms(d.publishedAt),
        language: d.language,
        sourceKind: d.sourceKind,
        rightsBasis: d.rightsBasis,
        rightsReference: d.rightsReference,
        rightsCheckedOn: d.rightsCheckedOn && ms(d.rightsCheckedOn),
      }
    );
  }

  async saveDeposit(input: {
    sha256: string;
    byteSize: number;
    deposit: Deposit;
    extractorVersion: string;
    status: ExtractionStatus;
    events: readonly NewEvent[];
  }): Promise<void> {
    const { deposit } = input;
    // collectedAt and recordedAt are stamped by the database (trigger), never by this process.
    await this.prisma.$transaction(async (tx) => {
      const document = await tx.newsDocument.create({
        data: {
          sha256: input.sha256,
          byteSize: input.byteSize,
          issuerTeamId: deposit.issuerTeamId,
          sourceUrl: deposit.sourceUrl,
          sourceKind: deposit.sourceKind,
          publishedAt: new Date(deposit.publishedAt),
          language: deposit.language,
          rightsBasis: deposit.rightsBasis,
          rightsReference: deposit.rightsReference,
          rightsCheckedOn:
            deposit.rightsCheckedOn === null
              ? null
              : new Date(deposit.rightsCheckedOn),
        },
      });
      const extraction = await tx.newsExtraction.create({
        data: {
          documentId: document.id,
          extractorVersion: input.extractorVersion,
          status: input.status,
        },
      });
      await tx.newsEvent.createMany({
        data: input.events.map((e) => ({
          extractionId: extraction.id,
          playerName: e.playerName,
          category: e.category,
          status: e.status,
          evidenceStart: e.evidence.start,
          evidenceEnd: e.evidence.end,
          evidenceSha256: e.evidence.sha256,
          linkOutcome: e.linkOutcome,
          scheduleVersionId: e.match?.scheduleVersionId ?? null,
          expiresAt: new Date(e.expiresAt),
          expiryRule: e.expiryRule,
          expiryQuality: e.expiryQuality,
        })),
      });
    });
  }

  async removalScopes(sha256: string): Promise<RemovalScope[]> {
    const rows = await this.prisma.newsRemoval.findMany({ where: { sha256 } });
    return rows.map((r) => r.scope);
  }

  async recordRemoval(
    sha256: string,
    scope: RemovalScope,
    reason: RemovalReason,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.newsRemoval.createMany({
        data: [{ sha256, scope, reason }],
        skipDuplicates: true,
      });
      if (scope !== 'TEXT_AND_FACTS') return;
      const document = { sha256 };
      await tx.newsEvent.deleteMany({ where: { extraction: { document } } });
      await tx.newsExtraction.deleteMany({ where: { document } });
      await tx.newsDocument.deleteMany({ where: document });
    });
  }

  async removedDigests(): Promise<string[]> {
    const rows = await this.prisma.newsRemoval.findMany({
      distinct: ['sha256'],
      select: { sha256: true },
    });
    return rows.map((r) => r.sha256);
  }

  async evidenceByDigest(): Promise<Map<string, Evidence[]>> {
    const rows = await this.prisma.newsDocument.findMany({
      select: {
        sha256: true,
        extractions: { select: { events: true } },
      },
    });
    const out = new Map<string, Evidence[]>();
    for (const row of rows) {
      out.set(row.sha256, [
        ...(out.get(row.sha256) ?? []),
        ...row.extractions.flatMap((x) =>
          x.events.map((e) => ({
            start: e.evidenceStart,
            end: e.evidenceEnd,
            sha256: e.evidenceSha256,
          })),
        ),
      ]);
    }
    return out;
  }

  async facts(): Promise<StoredFact[]> {
    const rows = await this.prisma.newsEvent.findMany({
      include: {
        scheduleVersion: true,
        extraction: {
          include: { document: { include: { issuerTeam: true } } },
        },
      },
    });
    return rows.map((e) => {
      const { document, recordedAt } = e.extraction;
      return {
        teamId: document.issuerTeamId as TeamId,
        teamName: document.issuerTeam.name,
        playerName: e.playerName,
        status: e.status,
        publishedAt: ms(document.publishedAt),
        recordedAt: ms(recordedAt),
        expiresAt: ms(e.expiresAt),
        kickoff: e.scheduleVersion && {
          scheduledKickoffAt: ms(e.scheduleVersion.scheduledKickoffAt),
          kickoffPrecision: e.scheduleVersion.kickoffPrecision,
        },
      };
    });
  }
}
