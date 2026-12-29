import { Prisma, PrismaClient } from '.prisma/engine-client';
import {
  OddsTarget,
  PreMatchOddsStore,
} from '../../application/ports/pre-match-odds';
import { instantFromEpochMs } from '../../domain/shared/instant';
import {
  checkPublicationAdmissibility,
  ScheduleForPublication,
} from '../../domain/temporal/lock';

type TargetsInput = Parameters<PreMatchOddsStore['targets']>[0];
type StoreInput = Parameters<PreMatchOddsStore['store']>[0];

const LATEST_SCHEDULE = {
  orderBy: { version: 'desc' },
  take: 1,
} as const;

const toSchedule = (v: {
  scheduledKickoffAt: Date;
  kickoffPrecision: ScheduleForPublication['kickoffPrecision'];
  status: ScheduleForPublication['status'];
  isConfirmed: boolean;
}): ScheduleForPublication => ({
  scheduledKickoffAt: instantFromEpochMs(v.scheduledKickoffAt.getTime()),
  kickoffPrecision: v.kickoffPrecision,
  status: v.status,
  isConfirmed: v.isConfirmed,
});

export class PrismaPreMatchOddsStore implements PreMatchOddsStore {
  constructor(private readonly prisma: PrismaClient) {}

  async targets(input: TargetsInput): Promise<readonly OddsTarget[]> {
    const links = new Map(
      (
        await this.prisma.providerEntityMapping.findMany({
          where: {
            provider: { code: input.providerCode },
            entityType: 'TEAM',
            validTo: null,
          },
          select: { teamId: true, externalId: true },
        })
      ).map((l) => [l.teamId, l.externalId]),
    );
    const matches = await this.prisma.match.findMany({
      where: {
        season: { competition: { code: { in: [...input.competitionCodes] } } },
        // Any version in the window; the latest one decides below.
        scheduleVersions: {
          some: {
            scheduledKickoffAt: {
              gte: new Date(input.from),
              lt: new Date(input.to),
            },
          },
        },
      },
      select: {
        id: true,
        homeTeamId: true,
        awayTeamId: true,
        homeTeam: { select: { name: true } },
        awayTeam: { select: { name: true } },
        season: { select: { competition: { select: { code: true } } } },
        scheduleVersions: LATEST_SCHEDULE,
      },
    });
    return matches
      .map((m) => ({
        matchId: m.id,
        label: `${m.homeTeam.name} - ${m.awayTeam.name}`,
        competitionCode: m.season.competition.code,
        homeExternalId: links.get(m.homeTeamId) ?? null,
        awayExternalId: links.get(m.awayTeamId) ?? null,
        schedule: toSchedule(m.scheduleVersions[0]),
      }))
      .filter(
        ({ schedule: { scheduledKickoffAt: k } }) =>
          k >= input.from && k < input.to,
      )
      .sort(
        (a, b) =>
          a.schedule.scheduledKickoffAt - b.schedule.scheduledKickoffAt ||
          a.label.localeCompare(b.label),
      );
  }

  store(input: StoreInput): Promise<'STORED' | 'UNCHANGED' | 'LOCKED'> {
    const { reading, matchId } = input;
    const { odds } = reading;
    if (odds === null) throw new Error('No odds to store.');
    return this.prisma.$transaction(async (tx) => {
      const operators = new Map(
        (await tx.marketOperator.findMany()).map((o) => [o.code, o.id]),
      );
      const provider = await tx.provider.findUniqueOrThrow({
        where: { code: input.providerCode },
      });
      const collectedAt = new Date(input.collectedAt);
      const known = await tx.sourceArtifact.findUnique({
        where: { sha256: reading.sha256 },
      });

      // Last step before writing: schedule and clock are read again.
      const schedule = await tx.matchScheduleVersion.findFirstOrThrow({
        where: { matchId },
        orderBy: LATEST_SCHEDULE.orderBy,
      });
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`
        SELECT clock_timestamp() AS "now"`;
      const admissible = checkPublicationAdmissibility(
        toSchedule(schedule),
        instantFromEpochMs(now.getTime()),
      );
      if (!admissible.ok) return 'LOCKED';

      const artifact =
        known ??
        (await tx.sourceArtifact.create({
          data: {
            sha256: reading.sha256,
            providerId: provider.id,
            mediaType: 'application/json',
            byteSize: reading.byteSize,
            collectedAt,
            // Update of the whole fixture as declared by the provider.
            publishedAt: new Date(odds.sourceUpdatedAt),
            publishedAtQuality: 'PUBLISHED',
          },
        }));
      await tx.sourceCollection.create({
        data: {
          providerId: provider.id,
          kind: 'API_SYNC',
          status: 'COMPLETED',
          toolVersion: input.toolVersion,
          startedAt: collectedAt,
          completedAt: collectedAt,
          artifacts: {
            create: {
              artifactId: artifact.id,
              collectedAt,
              originalName: reading.requestPath,
            },
          },
        },
      });
      if (known) return 'UNCHANGED';
      for (const quote of odds.quotes) {
        const operatorId = operators.get(quote.operator);
        if (!operatorId)
          throw new Error(`Unknown market operator ${quote.operator}.`);
        await tx.marketSnapshot.create({
          data: {
            matchId,
            operatorId,
            market: quote.market,
            // The provider declares neither a phase nor a quote time per bookmaker.
            declaredPhase: 'NONE',
            simultaneity: 'PROVIDER_GROUPED',
            quotedAt: null,
            sourceArtifactId: artifact.id,
            prices: {
              create: Object.entries(quote.prices).map(([outcome, price]) => ({
                outcome:
                  outcome as Prisma.MarketOutcomePriceCreateWithoutSnapshotInput['outcome'],
                decimalOdds: new Prisma.Decimal(price),
              })),
            },
          },
        });
      }
      return 'STORED';
    });
  }
}
