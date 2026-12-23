import { TeamId } from '../../domain/shared/ids';
import { Clock } from '../ports/clock';
import {
  IdentityResolutionStore,
  PendingTeamEntry,
} from '../ports/identity-resolution-store';

export interface PendingTeamGroup {
  readonly externalId: string;
  readonly observedName: string;
  readonly scopeKeys: readonly string[];
  /** Union of alias candidates; non-empty groups always require a manual decision. */
  readonly candidates: readonly string[];
  readonly queueIds: readonly string[];
}

export class IdentityResolutionError extends Error {}

/** Groups pending queue entries by provider identifier (the exact CSV team name). */
export function groupPendingTeams(
  entries: readonly PendingTeamEntry[],
): PendingTeamGroup[] {
  const groups = new Map<string, PendingTeamEntry[]>();
  for (const entry of entries) {
    groups.set(entry.externalId, [
      ...(groups.get(entry.externalId) ?? []),
      entry,
    ]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([externalId, list]) => ({
      externalId,
      observedName: list[0].observedName,
      scopeKeys: [...new Set(list.map((e) => e.scopeKey))].sort(),
      candidates: [...new Set(list.flatMap((e) => e.candidates))].sort(),
      queueIds: list.map((e) => e.queueId).sort(),
    }));
}

export function createIdentityResolution(deps: {
  readonly store: IdentityResolutionStore;
  readonly clock: Clock;
  readonly providerCode: string;
}) {
  const { store, clock, providerCode } = deps;
  const provider = () => store.providerIdByCode(providerCode);
  const requireNote = (note: string): string => {
    if (note.trim().length === 0) {
      throw new IdentityResolutionError('A non-blank note is required.');
    }
    return note.trim();
  };

  return {
    async listPending(): Promise<PendingTeamGroup[]> {
      return groupPendingTeams(await store.listPendingTeams(await provider()));
    },

    async mapToTeam(
      externalId: string,
      teamId: TeamId,
      note: string,
    ): Promise<number> {
      const providerId = await provider();
      if (!(await store.teamExists(teamId))) {
        throw new IdentityResolutionError(`Unknown team ${teamId}.`);
      }
      const group = groupPendingTeams(
        await store.listPendingTeams(providerId),
      ).find((g) => g.externalId === externalId);
      const resolved = await store.mapExternalIdToTeam({
        providerId,
        externalId,
        aliasName: group?.observedName,
        teamId,
        note: requireNote(note),
        resolvedAt: clock.now(),
      });
      if (resolved === 0) {
        throw new IdentityResolutionError(
          `No pending entry for "${externalId}".`,
        );
      }
      return resolved;
    },

    async createTeam(externalId: string, note: string) {
      const providerId = await provider();
      const group = groupPendingTeams(
        await store.listPendingTeams(providerId),
      ).find((g) => g.externalId === externalId);
      if (group === undefined) {
        throw new IdentityResolutionError(
          `No pending entry for "${externalId}".`,
        );
      }
      return store.createTeamForExternalId({
        providerId,
        externalId,
        teamName: group.observedName,
        note: requireNote(note),
        resolvedAt: clock.now(),
      });
    },

    /**
     * Creates one team per pending name that has no alias candidate. Names with candidates are
     * left for an explicit decision. Requires confirm=true; the note is stored on each mapping.
     */
    async createAllWithoutCandidates(input: {
      readonly confirm: boolean;
      readonly note: string;
    }): Promise<{
      readonly created: readonly { externalId: string; teamId: TeamId }[];
      readonly leftForManualDecision: readonly string[];
    }> {
      if (!input.confirm) {
        throw new IdentityResolutionError(
          'Bulk creation requires explicit confirmation.',
        );
      }
      const note = requireNote(input.note);
      const providerId = await provider();
      const groups = groupPendingTeams(
        await store.listPendingTeams(providerId),
      );
      const created: { externalId: string; teamId: TeamId }[] = [];
      for (const group of groups.filter((g) => g.candidates.length === 0)) {
        const { teamId } = await store.createTeamForExternalId({
          providerId,
          externalId: group.externalId,
          teamName: group.observedName,
          note,
          resolvedAt: clock.now(),
        });
        created.push({ externalId: group.externalId, teamId });
      }
      return {
        created,
        leftForManualDecision: groups
          .filter((g) => g.candidates.length > 0)
          .map((g) => g.externalId),
      };
    },

    /**
     * Maps every pending name whose candidates (alias or match evidence) designate exactly ONE
     * existing team. Requires confirm=true; each mapping stores the note. Names with zero or
     * several candidates are left for an explicit decision.
     */
    async acceptUniqueCandidates(input: {
      readonly confirm: boolean;
      readonly note: string;
    }): Promise<{
      readonly mapped: readonly { externalId: string; teamId: TeamId }[];
      readonly leftForManualDecision: readonly string[];
    }> {
      if (!input.confirm) {
        throw new IdentityResolutionError(
          'Accepting candidates requires explicit confirmation.',
        );
      }
      const note = requireNote(input.note);
      const providerId = await provider();
      const groups = groupPendingTeams(
        await store.listPendingTeams(providerId),
      );
      const mapped: { externalId: string; teamId: TeamId }[] = [];
      const left: string[] = [];
      for (const g of groups) {
        const teamId = g.candidates[0] as TeamId | undefined;
        if (
          g.candidates.length !== 1 ||
          teamId === undefined ||
          !(await store.teamExists(teamId))
        ) {
          left.push(g.externalId);
          continue;
        }
        await store.mapExternalIdToTeam({
          providerId,
          externalId: g.externalId,
          aliasName: g.observedName,
          teamId,
          note,
          resolvedAt: clock.now(),
        });
        mapped.push({ externalId: g.externalId, teamId });
      }
      return { mapped, leftForManualDecision: left };
    },

    async reject(queueId: string, note: string): Promise<void> {
      await store.reject({
        queueId,
        note: requireNote(note),
        resolvedAt: clock.now(),
      });
    },
  };
}
