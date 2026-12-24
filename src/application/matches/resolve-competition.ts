import { resolveIdentity } from '../../domain/identity/identity-resolution';
import { ArtifactId, CompetitionId, ProviderId } from '../../domain/shared/ids';
import { Instant } from '../../domain/shared/instant';
import { HistoryUnitOfWork } from '../ports/history-store';

/**
 * Competition of a provider code, by exact mapping only. An unknown code is queued for a manual
 * decision and gives null.
 */
export async function resolveCompetition(
  uow: HistoryUnitOfWork,
  input: {
    readonly provider: { readonly id: ProviderId; readonly code: string };
    readonly externalId: string;
    readonly at: Instant;
    readonly artifactId: ArtifactId;
  },
): Promise<{ readonly id: CompetitionId; readonly code: string } | null> {
  const { provider, externalId } = input;
  const resolution = resolveIdentity(
    {
      providerId: provider.id,
      entityType: 'COMPETITION',
      externalId,
      observedName: externalId,
      scope: { provider: provider.code },
      at: input.at,
    },
    await uow.findMappings(provider.id, 'COMPETITION', externalId),
    [],
  );
  if (resolution.status !== 'RESOLVED') {
    await uow.enqueueResolution(resolution.entry, input.artifactId);
    return null;
  }
  const id = resolution.internalId as CompetitionId;
  return { id, code: await uow.competitionCode(id) };
}
