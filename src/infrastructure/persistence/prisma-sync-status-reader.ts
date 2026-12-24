import { PrismaClient } from '.prisma/engine-client';
import { SyncStatusReader } from '../../application/ports/sync-status';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { LatestSync, SyncedTarget } from '../../domain/temporal/sync-readiness';

/** Stored request path, e.g. "/v4/competitions/FL1/matches?season=2026&status=...". */
function targetOf(requestPath: string): SyncedTarget | null {
  const m =
    /^\/v4\/competitions\/([A-Z0-9]+)\/matches\?(?:.*&)?season=(\d{4})(?:&|$)/.exec(
      requestPath,
    );
  return m
    ? { providerCompetitionCode: m[1], seasonStartYear: Number(m[2]) }
    : null;
}

export class PrismaSyncStatusReader implements SyncStatusReader {
  constructor(private readonly prisma: PrismaClient) {}

  async databaseNow(): Promise<Instant> {
    const [{ now }] = await this.prisma.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp() AS "now"`;
    return instantFromEpochMs(now.getTime());
  }

  async latestSync(providerCode: string): Promise<LatestSync | null> {
    const c = await this.prisma.sourceCollection.findFirst({
      where: { kind: 'API_SYNC', provider: { code: providerCode } },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        status: true,
        completedAt: true,
        artifacts: { select: { originalName: true } },
      },
    });
    if (!c) return null;
    return {
      status: c.status,
      completedAt: c.completedAt && instantFromEpochMs(c.completedAt.getTime()),
      targets: c.artifacts
        .map((a) => targetOf(a.originalName))
        .filter((t) => t !== null),
    };
  }
}
