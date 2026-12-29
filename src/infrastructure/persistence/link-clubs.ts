import { PrismaClient } from '.prisma/engine-client';
import { ReferenceSeed } from '../../application/ports/history-store';

export interface LinkReport {
  readonly alreadyLinked: number;
  readonly toLink: readonly string[];
  /** Nothing is written while this list is not empty. */
  readonly problems: readonly string[];
}

/**
 * Links clubs to a provider from a reviewed list: exact engine name, within the clubs that play in
 * the given competition season. All or nothing; an existing link is never changed.
 */
export function linkClubs(
  prisma: PrismaClient,
  input: {
    readonly provider: ReferenceSeed['provider'];
    readonly seasonLabel: string;
    /** Competition code, then club name, then provider id. */
    readonly links: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly note: string;
    readonly apply: boolean;
  },
): Promise<LinkReport> {
  return prisma.$transaction(async (tx) => {
    const { code, name } = input.provider;
    const existing = await tx.providerEntityMapping.findMany({
      where: { provider: { code }, entityType: 'TEAM', validTo: null },
      select: { externalId: true, teamId: true },
    });
    const problems: string[] = [];
    const create: { externalId: string; teamId: string; label: string }[] = [];
    let alreadyLinked = 0;
    for (const [competition, clubs] of Object.entries(input.links)) {
      const matches = {
        some: {
          season: {
            label: input.seasonLabel,
            competition: { code: competition },
          },
        },
      };
      const teams = await tx.team.findMany({
        where: { OR: [{ homeMatches: matches }, { awayMatches: matches }] },
        select: { id: true, name: true },
      });
      for (const team of teams)
        if (!(team.name in clubs))
          problems.push(`${competition} ${team.name}: not in the list`);
      for (const [club, id] of Object.entries(clubs)) {
        const externalId = String(id);
        const label = `${competition} ${club} = ${externalId}`;
        const found = teams.filter((t) => t.name === club);
        if (found.length !== 1) {
          problems.push(`${label}: ${found.length} clubs with this name`);
          continue;
        }
        const teamId = found[0].id;
        const held = existing.filter(
          (l) => l.externalId === externalId || l.teamId === teamId,
        );
        if (held.length === 0) create.push({ externalId, teamId, label });
        else if (
          held.every((l) => l.externalId === externalId && l.teamId === teamId)
        )
          alreadyLinked += 1;
        else problems.push(`${label}: another link exists`);
      }
    }
    if (input.apply && problems.length === 0 && create.length > 0) {
      const provider = await tx.provider.upsert({
        where: { code },
        update: {},
        create: { code, name },
      });
      await tx.providerEntityMapping.createMany({
        data: create.map(({ externalId, teamId }) => ({
          providerId: provider.id,
          entityType: 'TEAM' as const,
          externalId,
          teamId,
          validFrom: new Date(0),
          origin: 'SEED' as const,
          note: input.note,
        })),
      });
    }
    return { alreadyLinked, toLink: create.map((c) => c.label), problems };
  });
}
