import { Prisma, PrismaClient } from '.prisma/engine-client';
import {
  IdentityResolutionStore,
  PendingTeamEntry,
} from '../../application/ports/identity-resolution-store';
import { normalizeName } from '../../domain/identity/identity-resolution';
import { ProviderId, TeamId } from '../../domain/shared/ids';
import { Instant } from '../../domain/shared/instant';
import { OPEN_VALIDITY_START } from './prisma-history-store';

export class PrismaIdentityResolutionStore implements IdentityResolutionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async providerIdByCode(code: string): Promise<ProviderId> {
    const p = await this.prisma.provider.findUniqueOrThrow({ where: { code } });
    return p.id as ProviderId;
  }

  async listPendingTeams(
    providerId: ProviderId,
  ): Promise<readonly PendingTeamEntry[]> {
    const rows = await this.prisma.identityResolutionQueue.findMany({
      where: { providerId, entityType: 'TEAM', status: 'PENDING' },
      orderBy: [{ externalId: 'asc' }, { scopeKey: 'asc' }],
    });
    return rows.map((r) => ({
      queueId: r.id,
      externalId: r.externalId,
      observedName: r.observedName,
      scopeKey: r.scopeKey,
      candidates: Array.isArray(r.candidates)
        ? r.candidates.filter((c): c is string => typeof c === 'string')
        : [],
    }));
  }

  async teamExists(teamId: TeamId): Promise<boolean> {
    return (await this.prisma.team.count({ where: { id: teamId } })) === 1;
  }

  mapExternalIdToTeam(input: {
    providerId: ProviderId;
    externalId: string;
    aliasName?: string;
    teamId: TeamId;
    note: string;
    resolvedAt: Instant;
  }): Promise<number> {
    return this.prisma.$transaction((tx) => mapInTx(tx, input));
  }

  createTeamForExternalId(input: {
    providerId: ProviderId;
    externalId: string;
    teamName: string;
    note: string;
    resolvedAt: Instant;
  }): Promise<{ teamId: TeamId; resolvedEntries: number }> {
    return this.prisma.$transaction(async (tx) => {
      const team = await tx.team.create({ data: { name: input.teamName } });
      const teamId = team.id as TeamId;
      const resolvedEntries = await mapInTx(tx, {
        ...input,
        aliasName: input.teamName,
        teamId,
      });
      return { teamId, resolvedEntries };
    });
  }

  async reject(input: {
    queueId: string;
    note: string;
    resolvedAt: Instant;
  }): Promise<void> {
    const { count } = await this.prisma.identityResolutionQueue.updateMany({
      where: { id: input.queueId, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        resolutionNote: input.note,
        resolvedAt: new Date(input.resolvedAt),
      },
    });
    if (count !== 1) {
      throw new Error(`No pending queue entry ${input.queueId}.`);
    }
  }
}

/**
 * One explicit decision: exact provider name -> team, valid for all time (a CSV team name is
 * a stable provider identifier). Adds an alias for future candidate proposals only.
 */
async function mapInTx(
  tx: Prisma.TransactionClient,
  input: {
    providerId: ProviderId;
    externalId: string;
    aliasName?: string;
    teamId: TeamId;
    note: string;
    resolvedAt: Instant;
  },
): Promise<number> {
  const aliasName = input.aliasName ?? input.externalId;
  const mapping = await tx.providerEntityMapping.create({
    data: {
      providerId: input.providerId,
      entityType: 'TEAM',
      externalId: input.externalId,
      teamId: input.teamId,
      validFrom: OPEN_VALIDITY_START,
      origin: 'MANUAL_RESOLUTION',
      note: input.note,
    },
  });
  await tx.teamAlias.upsert({
    where: {
      teamId_normalizedAlias: {
        teamId: input.teamId,
        normalizedAlias: normalizeName(aliasName),
      },
    },
    create: {
      teamId: input.teamId,
      alias: aliasName,
      normalizedAlias: normalizeName(aliasName),
    },
    update: {},
  });
  const { count } = await tx.identityResolutionQueue.updateMany({
    where: {
      providerId: input.providerId,
      entityType: 'TEAM',
      externalId: input.externalId,
      status: 'PENDING',
    },
    data: {
      status: 'RESOLVED',
      resolvedMappingId: mapping.id,
      resolvedAt: new Date(input.resolvedAt),
      resolutionNote: input.note,
    },
  });
  return count;
}
