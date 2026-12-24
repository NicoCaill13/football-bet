import { PrismaClient } from '.prisma/engine-client';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';

/** Database clock: the one that decides publication, restitution and sync freshness. */
export async function databaseNow(prisma: PrismaClient): Promise<Instant> {
  const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AS "now"`;
  return instantFromEpochMs(now.getTime());
}
