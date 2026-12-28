import { PrismaClient } from '.prisma/engine-client';
import {
  CalendarOutcome,
  CalendarStore,
} from '../../application/ports/calendar-store';

type StoreInput = Parameters<CalendarStore['store']>[0];

export class PrismaCalendarStore implements CalendarStore {
  constructor(private readonly prisma: PrismaClient) {}

  store(input: StoreInput): Promise<CalendarOutcome> {
    const { file } = input;
    return this.prisma.$transaction(
      async (tx) => {
        const provider = await tx.provider.findUnique({
          where: { code: input.providerCode },
        });
        const inLeagues = {
          season: {
            label: file.seasonLabel,
            competition: { code: { in: [...input.leagues] } },
          },
        };
        const clubs = await tx.team.findMany({
          where: {
            OR: [
              { homeMatches: { some: inLeagues } },
              { awayMatches: { some: inLeagues } },
            ],
          },
          select: { id: true, name: true },
        });
        const leaguesHeld = await tx.season.count({
          where: { ...inLeagues.season, matches: { some: {} } },
        });
        if (!provider || leaguesHeld < input.leagues.length)
          return { ok: false, unlinkedClubs: null };

        const links = await tx.providerEntityMapping.findMany({
          where: { providerId: provider.id, entityType: 'TEAM', validTo: null },
          select: { externalId: true, teamId: true },
        });
        const linked = new Set(links.map((l) => l.teamId));
        const unlinked = clubs.filter((c) => !linked.has(c.id));
        if (unlinked.length > 0)
          return {
            ok: false,
            unlinkedClubs: unlinked.map((c) => c.name).sort(),
          };

        const collectedAt = new Date(input.collectedAt);
        const known = await tx.sourceArtifact.findUnique({
          where: { sha256: file.sha256 },
        });
        const artifact =
          known ??
          (await tx.sourceArtifact.create({
            data: {
              sha256: file.sha256,
              providerId: provider.id,
              mediaType: 'application/json',
              byteSize: file.byteSize,
              collectedAt,
              collections: {
                create: {
                  collectedAt,
                  originalName: file.requestPath,
                  collection: {
                    create: {
                      providerId: provider.id,
                      kind: 'API_SYNC',
                      status: 'COMPLETED',
                      toolVersion: input.toolVersion,
                      startedAt: collectedAt,
                      completedAt: collectedAt,
                    },
                  },
                },
              },
            },
          }));

        const teamOf = new Map(links.map((l) => [l.externalId, l.teamId]));
        const common = {
          sourceArtifactId: artifact.id,
          providerCompetitionId: file.providerCompetitionId,
          seasonLabel: file.seasonLabel,
        };
        const entries = file.fixtures.flatMap((f) =>
          f.teamExternalIds.flatMap((externalId) => {
            const teamId = teamOf.get(externalId);
            return teamId
              ? [
                  {
                    ...common,
                    teamId,
                    providerFixtureId: f.externalId,
                    kickoffAt: new Date(f.kickoffAt),
                  },
                ]
              : [];
          }),
        );
        // Same answer read again: only the fixtures of clubs linked since then are added.
        const added = await tx.teamCalendarEntry.createMany({
          data: entries,
          skipDuplicates: true,
        });
        await tx.calendarCoverage.createMany({
          data: [
            {
              ...common,
              playedFixtures: file.fixtures.length,
              completeBefore: new Date(input.completeBefore),
            },
          ],
          skipDuplicates: true,
        });
        return {
          ok: true,
          followedTeams: new Set(entries.map((e) => e.teamId)).size,
          entriesAdded: added.count,
        };
      },
      { timeout: 60_000, maxWait: 30_000 },
    );
  }
}
