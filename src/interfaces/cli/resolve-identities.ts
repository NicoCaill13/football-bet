import { parseArgs } from 'node:util';
import { PrismaClient } from '.prisma/engine-client';
import { FOOTBALL_DATA_CO_UK } from '../../application/history/history-reference';
import { createIdentityResolution } from '../../application/history/resolve-identities';
import { TeamId } from '../../domain/shared/ids';
import { SystemClock } from '../../infrastructure/clock/system-clock';
import { PrismaIdentityResolutionStore } from '../../infrastructure/persistence/prisma-identity-resolution-store';

const USAGE = `Usage (TEAM identities; --provider FOOTBALL_DATA_CO_UK (default) or FOOTBALL_DATA_ORG;
every decision needs --note):
  resolve-identities --list
  resolve-identities --accept-unique-candidates --confirm --note "<why>"
  resolve-identities --map "<csv team name>" --team <team uuid> --note "<why>"
  resolve-identities --create "<csv team name>" --note "<why>"
  resolve-identities --create-all-without-candidates --confirm --note "<why>"
  resolve-identities --reject <queue id> --note "<why>"
Names with alias candidates are never created in bulk. Unique candidates come from exact aliases or
exact match evidence (same kickoff instant and score); accepting them is an explicit decision.
Requires ENGINE_DATABASE_URL.`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      list: { type: 'boolean', default: false },
      map: { type: 'string' },
      team: { type: 'string' },
      create: { type: 'string' },
      'create-all-without-candidates': { type: 'boolean', default: false },
      'accept-unique-candidates': { type: 'boolean', default: false },
      provider: { type: 'string', default: FOOTBALL_DATA_CO_UK },
      confirm: { type: 'boolean', default: false },
      reject: { type: 'string' },
      note: { type: 'string', default: '' },
      help: { type: 'boolean', default: false },
    },
  });
  const actions = [
    values.list,
    values.map !== undefined,
    values.create !== undefined,
    values['create-all-without-candidates'],
    values['accept-unique-candidates'],
    values.reject !== undefined,
  ].filter(Boolean).length;
  if (values.help || actions !== 1) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = values.help ? 0 : 2;
    return;
  }
  if (!process.env.ENGINE_DATABASE_URL) {
    throw new Error('ENGINE_DATABASE_URL is required.');
  }
  const prisma = new PrismaClient();
  try {
    const resolution = createIdentityResolution({
      store: new PrismaIdentityResolutionStore(prisma),
      clock: new SystemClock(),
      providerCode: values.provider,
    });
    const out = (s: string) => process.stdout.write(`${s}\n`);
    if (values.list) {
      const groups = await resolution.listPending();
      out(`${groups.length} pending team name(s)`);
      for (const g of groups) {
        out(
          `- "${g.externalId}"${
            g.observedName !== g.externalId ? ` (${g.observedName})` : ''
          }  scopes=${g.scopeKeys.length}  candidates=${
            g.candidates.length === 0 ? 'none' : g.candidates.join(',')
          }`,
        );
      }
    } else if (values.map !== undefined) {
      if (!values.team) throw new Error('--map requires --team <uuid>.');
      const n = await resolution.mapToTeam(
        values.map,
        values.team as TeamId,
        values.note,
      );
      out(
        `Mapped "${values.map}" -> ${values.team} (${n} queue entries resolved)`,
      );
    } else if (values.create !== undefined) {
      const r = await resolution.createTeam(values.create, values.note);
      out(
        `Created team ${r.teamId} for "${values.create}" (${r.resolvedEntries} entries)`,
      );
    } else if (values['accept-unique-candidates']) {
      const r = await resolution.acceptUniqueCandidates({
        confirm: values.confirm,
        note: values.note,
      });
      out(`Mapped ${r.mapped.length} name(s) to their unique candidate.`);
      for (const m of r.mapped) out(`  "${m.externalId}" -> ${m.teamId}`);
      out(`Left for manual decision: ${r.leftForManualDecision.length}`);
    } else if (values['create-all-without-candidates']) {
      const r = await resolution.createAllWithoutCandidates({
        confirm: values.confirm,
        note: values.note,
      });
      out(`Created ${r.created.length} team(s).`);
      for (const c of r.created) out(`+ "${c.externalId}" -> ${c.teamId}`);
      out(`Left for manual decision: ${r.leftForManualDecision.length}`);
      for (const n of r.leftForManualDecision) out(`? "${n}"`);
    } else if (values.reject !== undefined) {
      await resolution.reject(values.reject, values.note);
      out(`Rejected ${values.reject}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
