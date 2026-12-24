import { Instant } from '../../domain/shared/instant';
import { LatestSync } from '../../domain/temporal/sync-readiness';

/** Read side of the calendar collections, for the publication guard. */
export interface SyncStatusReader {
  databaseNow(): Promise<Instant>;
  /** Latest started API sync of one provider, whatever its status. */
  latestSync(providerCode: string): Promise<LatestSync | null>;
}
