import { PrismaClient } from '.prisma/engine-client';
import {
  DetailsFile,
  DetailsOutcome,
  MatchDetailsStore,
} from '../../application/ports/match-details-store';
import { databaseNow } from './database-now';

/** API-Football declares no version of its xG method. */
const METHOD_VERSION = 'UNKNOWN';
const TRANSACTION_TIMEOUT_MS = 120_000;

/**
 * Availability is the collection instant, OBSERVED. The kickoff + 150 min estimate of results is
 * never valid for xG (spec 3): a historical study must state its own assumption.
 */
export class PrismaMatchDetailsStore implements MatchDetailsStore {
  constructor(private readonly prisma: PrismaClient) {}

  async store(input: {
    readonly providerCode: string;
    readonly toolVersion: string;
    readonly files: readonly DetailsFile[];
  }): Promise<readonly DetailsOutcome[]> {
    const { files } = input;
    const now = new Date(await databaseNow(this.prisma));
    if (files.some((f) => f.details.collectedAt > now.getTime()))
      throw new Error('A details file is dated in the future.');
    const provider = await this.prisma.provider.findUnique({
      where: { code: input.providerCode },
    });
    if (!provider) return files.map(() => 'MATCH_NOT_LINKED');

    return this.prisma.$transaction(
      async (tx) => {
        // Two runs at once would both see "nothing stored yet".
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('match-details'))`;
        const links = await tx.providerEntityMapping.findMany({
          where: {
            providerId: provider.id,
            entityType: 'MATCH',
            validTo: null,
            externalId: { in: files.map((f) => f.details.externalMatchId) },
          },
          select: { externalId: true, matchId: true },
        });
        const matchOf = new Map(links.map((l) => [l.externalId, l.matchId]));
        const latest = {
          where: {
            matchId: { in: links.flatMap((l) => l.matchId ?? []) },
            sourceArtifact: { providerId: provider.id },
          },
          include: { sourceArtifact: { select: { collectedAt: true } } },
          orderBy: { sourceArtifact: { collectedAt: 'asc' as const } },
        };
        // The last one of each match wins: the most recent collection.
        const xg = new Map(
          (await tx.matchExpectedGoals.findMany(latest)).map((r) => [
            r.matchId,
            {
              at: r.sourceArtifact.collectedAt.getTime(),
              value: `${r.homeExpectedGoals.toFixed(3)}|${r.awayExpectedGoals.toFixed(3)}`,
            },
          ]),
        );
        const reds = new Map(
          (await tx.matchDismissals.findMany(latest)).map((r) => [
            r.matchId,
            {
              at: r.sourceArtifact.collectedAt.getTime(),
              value: `${r.homeFirstRedMinute}|${r.awayFirstRedMinute}`,
            },
          ]),
        );

        let collectionId: string | null = null;
        const outcomes: DetailsOutcome[] = [];
        for (const { details: d, ...file } of files) {
          const matchId = matchOf.get(d.externalMatchId);
          if (!matchId) {
            outcomes.push('MATCH_NOT_LINKED');
            continue;
          }
          if (!d.expectedGoals && !d.dismissals) {
            outcomes.push('NOTHING_TO_STORE');
            continue;
          }
          const isNews = (
            known: { at: number; value: string } | undefined,
            value: string,
          ) => !known || (d.collectedAt > known.at && value !== known.value);
          const xgValue =
            d.expectedGoals &&
            `${d.expectedGoals.home.toFixed(3)}|${d.expectedGoals.away.toFixed(3)}`;
          const redValue =
            d.dismissals && `${d.dismissals.home}|${d.dismissals.away}`;
          const writeXg = xgValue !== null && isNews(xg.get(matchId), xgValue);
          const writeReds =
            redValue !== null && isNews(reds.get(matchId), redValue);
          if (!writeXg && !writeReds) {
            outcomes.push('ALREADY_STORED');
            continue;
          }
          const collectedAt = new Date(d.collectedAt);
          collectionId ??= (
            await tx.sourceCollection.create({
              data: {
                providerId: provider.id,
                kind: 'LOCAL_FILE_IMPORT',
                status: 'COMPLETED',
                toolVersion: input.toolVersion,
                startedAt: now,
                completedAt: now,
              },
            })
          ).id;
          const artifact = await tx.sourceArtifact.upsert({
            where: { sha256: file.sha256 },
            update: {},
            create: {
              sha256: file.sha256,
              providerId: provider.id,
              mediaType: 'application/json',
              byteSize: file.byteSize,
              collectedAt,
              collections: {
                create: { collectionId, collectedAt, originalName: file.name },
              },
            },
          });
          const source = {
            matchId,
            sourceArtifactId: artifact.id,
            availableAt: collectedAt,
            availabilityQuality: 'OBSERVED' as const,
          };
          if (writeXg) {
            await tx.matchExpectedGoals.create({
              data: {
                ...source,
                methodVersion: METHOD_VERSION,
                homeExpectedGoals: d.expectedGoals!.home,
                awayExpectedGoals: d.expectedGoals!.away,
              },
            });
            xg.set(matchId, { at: d.collectedAt, value: xgValue });
          }
          if (writeReds) {
            await tx.matchDismissals.create({
              data: {
                ...source,
                homeFirstRedMinute: d.dismissals!.home,
                awayFirstRedMinute: d.dismissals!.away,
              },
            });
            reds.set(matchId, { at: d.collectedAt, value: redValue });
          }
          outcomes.push('STORED');
        }
        return outcomes;
      },
      { timeout: TRANSACTION_TIMEOUT_MS, maxWait: 30_000 },
    );
  }
}
