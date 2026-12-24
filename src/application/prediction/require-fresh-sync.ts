import { checkSyncReadiness } from '../../domain/temporal/sync-readiness';
import {
  FOOTBALL_DATA_ORG,
  FOOTBALL_DATA_ORG_SEED,
} from '../fixtures/sync-fixtures';
import { SyncStatusReader } from '../ports/sync-status';

/**
 * Publication guard, called once before any manifest or prediction. One incomplete target blocks
 * every competition: UCL depends on the five leagues, and PPL / DED are its context.
 */
export async function requireFreshSync(
  reader: SyncStatusReader,
): Promise<void> {
  const latest = await reader.latestSync(FOOTBALL_DATA_ORG);
  const readiness = checkSyncReadiness({
    latest,
    databaseNow: await reader.databaseNow(),
    requiredCompetitionCodes: Object.keys(
      FOOTBALL_DATA_ORG_SEED.competitionMappings,
    ),
  });
  if (!readiness.ok) {
    const { reason, detail } = readiness.error;
    throw new Error(
      `Publication refused: ${reason} (latest football-data.org sync: ${detail}). Run a complete sync-fixtures first.`,
    );
  }
}
