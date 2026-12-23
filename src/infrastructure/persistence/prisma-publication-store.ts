import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '.prisma/engine-client';
import { PredictionModel } from '../../application/ports/backtest-store';
import {
  CompetitionCoverage,
  PublicationReader,
  PublicationRequest,
  PublicationStore,
  PublishedPrediction,
  PublishRejection,
} from '../../application/ports/publication-store';
import { Instant, instantFromEpochMs } from '../../domain/shared/instant';
import { err, ok, Result } from '../../domain/shared/result';
import { KickoffPrecision, ScheduleStatus } from '../../domain/temporal/lock';
import {
  decidePublication,
  PublicationPolicy,
} from '../../domain/temporal/publication';

interface LatestScheduleRow {
  id: string;
  scheduledKickoffAt: Date;
  kickoffPrecision: KickoffPrecision;
  status: ScheduleStatus;
  isConfirmed: boolean;
}

class Rejected extends Error {
  constructor(readonly reason: PublishRejection) {
    super(reason);
  }
}

export class PrismaPublicationStore implements PublicationStore {
  constructor(private readonly prisma: PrismaClient) {}

  async databaseNow(): Promise<Instant> {
    return databaseNow(this.prisma);
  }

  async publishedScheduleVersions(
    manifestId: string,
  ): Promise<ReadonlySet<string>> {
    const rows = await this.prisma.prediction.findMany({
      where: { manifestId },
      select: { matchId: true, scheduleVersionId: true },
    });
    return new Set(rows.map((r) => `${r.matchId}|${r.scheduleVersionId}`));
  }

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

async function databaseNow(prisma: PrismaClient): Promise<Instant> {
  const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`
    SELECT clock_timestamp() AS "now"`;
  return instantFromEpochMs(now.getTime());
}

/** Read side of publications: every read carries the database clock for the lock recheck. */
export class PrismaPublicationReader implements PublicationReader {
  constructor(private readonly prisma: PrismaClient) {}

  async databaseNow(): Promise<Instant> {
    return databaseNow(this.prisma);
  }

  async listLatestPublished(
    from: Instant,
    to: Instant,
  ): Promise<PublishedPrediction[]> {
    const rows = await this.prisma.$queryRaw<PublishedRow[]>`
      WITH latest_schedule AS (
        SELECT DISTINCT ON ("matchId") *
        FROM "MatchScheduleVersion"
        ORDER BY "matchId", "version" DESC
      ),
      latest_prediction AS (
        SELECT DISTINCT ON (p."matchId", p."model") p.*
        FROM "Prediction" p
        JOIN "ExperimentManifest" e ON e."id" = p."manifestId" AND e."runKind" = 'PRE_MATCH'
        ORDER BY p."matchId", p."model", p."decisionAt" DESC, p."createdAt" DESC
      )
      SELECT p."id" AS "predictionId", e."manifestSha256", c."code" AS "competitionCode",
             ht."name" AS "homeTeam", at."name" AS "awayTeam", p."model"::text AS "model",
             p."decisionAt", p."lockAt", p."scheduleVersionId",
             s."id" AS "latestScheduleVersionId", s."scheduledKickoffAt",
             s."kickoffPrecision"::text AS "kickoffPrecision", s."status"::text AS "status",
             s."isConfirmed",
             mr."homeWin", mr."draw", mr."awayWin", ou."over", ou."under",
             b."yes" AS "bttsYes", b."no" AS "bttsNo"
      FROM latest_prediction p
      JOIN "ExperimentManifest" e ON e."id" = p."manifestId"
      JOIN latest_schedule s ON s."matchId" = p."matchId"
      JOIN "Match" m ON m."id" = p."matchId"
      JOIN "Season" se ON se."id" = m."seasonId"
      JOIN "Competition" c ON c."id" = se."competitionId"
      JOIN "Team" ht ON ht."id" = m."homeTeamId"
      JOIN "Team" at ON at."id" = m."awayTeamId"
      JOIN "PredictionMatchResult" mr ON mr."predictionId" = p."id"
      LEFT JOIN "PredictionOverUnder25" ou ON ou."predictionId" = p."id"
      LEFT JOIN "PredictionBtts" b ON b."predictionId" = p."id"
      WHERE s."scheduledKickoffAt" BETWEEN ${new Date(from)} AND ${new Date(to)}
      ORDER BY s."scheduledKickoffAt", c."code", ht."name"`;
    return rows.map((r) => ({
      predictionId: r.predictionId,
      manifestSha256: r.manifestSha256,
      competitionCode: r.competitionCode,
      homeTeam: r.homeTeam,
      awayTeam: r.awayTeam,
      model: r.model,
      decisionAt: instantFromEpochMs(r.decisionAt.getTime()),
      lockAt: instantFromEpochMs(r.lockAt.getTime()),
      scheduleVersionId: r.scheduleVersionId,
      latestScheduleVersionId: r.latestScheduleVersionId,
      latestSchedule: {
        scheduledKickoffAt: instantFromEpochMs(r.scheduledKickoffAt.getTime()),
        kickoffPrecision: r.kickoffPrecision,
        status: r.status,
        isConfirmed: r.isConfirmed,
      },
      probabilities:
        r.over !== null &&
        r.under !== null &&
        r.bttsYes !== null &&
        r.bttsNo !== null
          ? {
              homeWin: r.homeWin,
              draw: r.draw,
              awayWin: r.awayWin,
              over25: r.over,
              under25: r.under,
              bttsYes: r.bttsYes,
              bttsNo: r.bttsNo,
            }
          : { homeWin: r.homeWin, draw: r.draw, awayWin: r.awayWin },
    }));
  }

  async coverage(from: Instant, to: Instant): Promise<CompetitionCoverage[]> {
    const rows = await this.prisma.$queryRaw<
      { competitionCode: string; upcoming: bigint; confirmed: bigint }[]
    >`
      WITH latest_schedule AS (
        SELECT DISTINCT ON ("matchId") *
        FROM "MatchScheduleVersion"
        ORDER BY "matchId", "version" DESC
      )
      SELECT c."code" AS "competitionCode", COUNT(*) AS "upcoming",
             COUNT(*) FILTER (WHERE s."status" = 'SCHEDULED' AND s."isConfirmed") AS "confirmed"
      FROM latest_schedule s
      JOIN "Match" m ON m."id" = s."matchId"
      JOIN "Season" se ON se."id" = m."seasonId"
      JOIN "Competition" c ON c."id" = se."competitionId"
      WHERE s."scheduledKickoffAt" BETWEEN ${new Date(from)} AND ${new Date(to)}
      GROUP BY c."code"
      ORDER BY c."code"`;
    return rows.map((r) => ({
      competitionCode: r.competitionCode,
      upcoming: Number(r.upcoming),
      confirmed: Number(r.confirmed),
    }));
  }

  async pendingIdentities(): Promise<Readonly<Record<string, number>>> {
    const rows = await this.prisma.$queryRaw<
      { provider: string; pending: bigint }[]
    >`
      SELECT p."code" AS "provider", COUNT(*) AS "pending"
      FROM "IdentityResolutionQueue" q
      JOIN "Provider" p ON p."id" = q."providerId"
      WHERE q."status" = 'PENDING'
      GROUP BY p."code"
      ORDER BY p."code"`;
    return Object.fromEntries(rows.map((r) => [r.provider, Number(r.pending)]));
  }
}

interface PublishedRow {
  predictionId: string;
  manifestSha256: string;
  competitionCode: string;
  homeTeam: string;
  awayTeam: string;
  model: PredictionModel;
  decisionAt: Date;
  lockAt: Date;
  scheduleVersionId: string;
  latestScheduleVersionId: string;
  scheduledKickoffAt: Date;
  kickoffPrecision: KickoffPrecision;
  status: ScheduleStatus;
  isConfirmed: boolean;
  homeWin: number;
  draw: number;
  awayWin: number;
  over: number | null;
  under: number | null;
  bttsYes: number | null;
  bttsNo: number | null;
}

function isDatabaseGuardRejection(e: unknown): boolean {
  return e instanceof Error && e.message.includes('engine: pre-match');
}
