import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '.prisma/engine-client';
import {
  PublicationRequest,
  PublicationStore,
  PublishRejection,
} from '../../application/ports/publication-store';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { err, ok, Result } from '../../domain/shared/result';
import {
  decidePublication,
  PublicationPolicy,
} from '../../domain/temporal/publication';

interface LatestScheduleRow {
  id: string;
  scheduledKickoffAt: Date;
  kickoffPrecision: 'EXACT_TIME' | 'DATE_ONLY';
  status: 'SCHEDULED' | 'POSTPONED' | 'SUSPENDED' | 'CANCELLED';
  isConfirmed: boolean;
}

class Rejected extends Error {
  constructor(readonly reason: PublishRejection) {
    super(reason);
  }
}

export class PrismaPublicationStore implements PublicationStore {
  constructor(private readonly prisma: PrismaClient) {}

  async publish(
    request: PublicationRequest,
    policy: PublicationPolicy,
  ): Promise<
    Result<{ predictionId: string; lockAt: Instant }, PublishRejection>
  > {
    try {
      const value = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Match" WHERE "id" = ${request.matchId}::uuid FOR UPDATE`;
        if (locked.length === 0) throw new Rejected('MATCH_NOT_FOUND');
        const [latest] = await tx.$queryRaw<LatestScheduleRow[]>`
          SELECT "id", "scheduledKickoffAt", "kickoffPrecision", "status", "isConfirmed"
          FROM "MatchScheduleVersion"
          WHERE "matchId" = ${request.matchId}::uuid
          ORDER BY "version" DESC
          LIMIT 1`;
        if (!latest) throw new Rejected('MATCH_NOT_FOUND');
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AS "now"`;
        const decision = decidePublication({
          usedScheduleVersionId: request.scheduleVersionId,
          latestScheduleVersionId: latest.id,
          latestSchedule: {
            scheduledKickoffAt: instantFromEpochMs(
              latest.scheduledKickoffAt.getTime(),
            ),
            kickoffPrecision: latest.kickoffPrecision,
            status: latest.status,
            isConfirmed: latest.isConfirmed,
          },
          decisionAt: request.decisionAt,
          databaseNow: instantFromEpochMs(now.getTime()),
          policy,
        });
        if (!decision.ok) throw new Rejected(decision.error);
        const id = randomUUID();
        const p = request.probabilities;
        await tx.prediction.create({
          data: {
            id,
            matchId: request.matchId,
            scheduleVersionId: request.scheduleVersionId,
            manifestId: request.manifestId,
            model: request.model,
            scopeKey: request.scopeKey,
            decisionAt: new Date(request.decisionAt),
            lockAt: new Date(decision.value.lockAt),
            matchResult: {
              create: { homeWin: p.homeWin, draw: p.draw, awayWin: p.awayWin },
            },
            ...('over25' in p
              ? {
                  overUnder25: { create: { over: p.over25, under: p.under25 } },
                  btts: { create: { yes: p.bttsYes, no: p.bttsNo } },
                }
              : {}),
          },
        });
        return { predictionId: id, lockAt: decision.value.lockAt };
      });
      return ok(value);
    } catch (e) {
      if (e instanceof Rejected) return err(e.reason);
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return err('ALREADY_PUBLISHED');
      }
      if (isDatabaseGuardRejection(e)) return err('REJECTED_BY_DATABASE_GUARD');
      throw e;
    }
  }
}

function isDatabaseGuardRejection(e: unknown): boolean {
  return e instanceof Error && e.message.includes('engine: pre-match');
}
