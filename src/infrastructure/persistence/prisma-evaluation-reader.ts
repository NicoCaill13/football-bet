import { Prisma, PrismaClient } from '.prisma/engine-client';
import {
  EvaluationReader,
  EvaluationSnapshot,
  OfficialPrediction,
  ResultVersion,
} from '../../application/ports/evaluation-reader';
import { PredictionModel } from '../../application/ports/prediction-store';
import { instantFromEpochMs } from '../../domain/shared/instant';
import { ResultKind } from '../../domain/shared/result-kind';
import { ScheduleStatus } from '../../domain/temporal/lock';

const toInstant = (date: Date) => instantFromEpochMs(date.getTime());

export class PrismaEvaluationReader implements EvaluationReader {
  constructor(private readonly prisma: PrismaClient) {}

  /** PostgreSQL itself refuses any write in this transaction. */
  read(competitionCodes: readonly string[]): Promise<EvaluationSnapshot> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AS "now"`;
        return {
          now: toInstant(now),
          predictions: await readPredictions(tx, competitionCodes),
          results: await readResults(tx, competitionCodes),
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 60_000,
      },
    );
  }
}

async function readPredictions(
  tx: Prisma.TransactionClient,
  competitionCodes: readonly string[],
): Promise<OfficialPrediction[]> {
  const rows = await tx.$queryRaw<PredictionRow[]>`
    WITH official AS (
      SELECT DISTINCT ON (p."matchId", p."model") p.*, e."modelVersion"
      FROM "Prediction" p
      JOIN "ExperimentManifest" e ON e."id" = p."manifestId" AND e."runKind" = 'PRE_MATCH'
      ORDER BY p."matchId", p."model", p."decisionAt" DESC, p."createdAt" DESC, p."id"
    )
    SELECT p."matchId", c."code" AS "competitionCode", se."label" AS "seasonLabel",
           ht."name" AS "homeTeam", at."name" AS "awayTeam",
           p."model"::text AS "model", p."modelVersion", p."decisionAt",
           used."scheduledKickoffAt" AS "predictedKickoffAt",
           latest."scheduledKickoffAt", latest."status"::text AS "status",
           mr."homeWin", mr."draw", mr."awayWin", ou."over", ou."under",
           b."yes" AS "bttsYes", b."no" AS "bttsNo"
    FROM official p
    JOIN "MatchScheduleVersion" used ON used."id" = p."scheduleVersionId"
    JOIN LATERAL (
      SELECT "scheduledKickoffAt", "status" FROM "MatchScheduleVersion"
      WHERE "matchId" = p."matchId" ORDER BY "version" DESC LIMIT 1
    ) latest ON true
    JOIN "Match" m ON m."id" = p."matchId"
    JOIN "Season" se ON se."id" = m."seasonId"
    JOIN "Competition" c ON c."id" = se."competitionId"
    JOIN "Team" ht ON ht."id" = m."homeTeamId"
    JOIN "Team" at ON at."id" = m."awayTeamId"
    JOIN "PredictionMatchResult" mr ON mr."predictionId" = p."id"
    LEFT JOIN "PredictionOverUnder25" ou ON ou."predictionId" = p."id"
    LEFT JOIN "PredictionBtts" b ON b."predictionId" = p."id"
    WHERE c."code" = ANY(${[...competitionCodes]})
    ORDER BY latest."scheduledKickoffAt", p."matchId", p."model"`;
  return rows.map((r) => ({
    matchId: r.matchId,
    competitionCode: r.competitionCode,
    seasonLabel: r.seasonLabel,
    homeTeam: r.homeTeam,
    awayTeam: r.awayTeam,
    model: r.model,
    modelVersion: r.modelVersion,
    decisionAt: toInstant(r.decisionAt),
    predictedKickoffAt: toInstant(r.predictedKickoffAt),
    latestSchedule: {
      status: r.status,
      scheduledKickoffAt: toInstant(r.scheduledKickoffAt),
    },
    probabilities: {
      homeWin: r.homeWin,
      draw: r.draw,
      awayWin: r.awayWin,
      over25: r.over ?? undefined,
      under25: r.under ?? undefined,
      bttsYes: r.bttsYes ?? undefined,
      bttsNo: r.bttsNo ?? undefined,
    },
  }));
}

async function readResults(
  tx: Prisma.TransactionClient,
  competitionCodes: readonly string[],
): Promise<ResultVersion[]> {
  const rows = await tx.$queryRaw<ResultRow[]>`
    WITH latest_schedule AS (
      SELECT DISTINCT ON ("matchId") "matchId", "scheduledKickoffAt"
      FROM "MatchScheduleVersion" ORDER BY "matchId", "version" DESC
    ),
    latest_eligibility AS (
      SELECT DISTINCT ON ("matchId") "matchId", "eligibleForEvaluation"
      FROM "MatchEligibilityVersion" ORDER BY "matchId", "version" DESC
    )
    SELECT r."matchId", c."code" AS "competitionCode", r."version", r."kind"::text AS "kind",
           r."homeGoals", r."awayGoals", r."resultAvailableAt",
           r."resultAvailabilityQuality" = 'ESTIMATED' AS "availabilityEstimated",
           s."scheduledKickoffAt",
           COALESCE(el."eligibleForEvaluation", false) AS "eligibleForEvaluation"
    FROM "MatchResultVersion" r
    JOIN "Match" m ON m."id" = r."matchId"
    JOIN "Season" se ON se."id" = m."seasonId"
    JOIN "Competition" c ON c."id" = se."competitionId"
    JOIN latest_schedule s ON s."matchId" = r."matchId"
    LEFT JOIN latest_eligibility el ON el."matchId" = r."matchId"
    WHERE c."code" = ANY(${[...competitionCodes]})
    ORDER BY r."matchId", r."version"`;
  return rows.map(({ resultAvailableAt, scheduledKickoffAt, ...r }) => ({
    ...r,
    availableAt: toInstant(resultAvailableAt),
    latestKickoffAt: toInstant(scheduledKickoffAt),
  }));
}

interface PredictionRow {
  matchId: string;
  competitionCode: string;
  seasonLabel: string;
  homeTeam: string;
  awayTeam: string;
  model: PredictionModel;
  modelVersion: string;
  decisionAt: Date;
  predictedKickoffAt: Date;
  scheduledKickoffAt: Date;
  status: ScheduleStatus;
  homeWin: number;
  draw: number;
  awayWin: number;
  over: number | null;
  under: number | null;
  bttsYes: number | null;
  bttsNo: number | null;
}

interface ResultRow {
  matchId: string;
  competitionCode: string;
  version: number;
  kind: ResultKind;
  homeGoals: number | null;
  awayGoals: number | null;
  resultAvailableAt: Date;
  availabilityEstimated: boolean;
  scheduledKickoffAt: Date;
  eligibleForEvaluation: boolean;
}
