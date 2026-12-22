-- CreateEnum
CREATE TYPE "EntityType" AS ENUM ('TEAM', 'COMPETITION', 'SEASON', 'MATCH');

-- CreateEnum
CREATE TYPE "TimestampQuality" AS ENUM ('OBSERVED', 'PUBLISHED', 'ESTIMATED');

-- CreateEnum
CREATE TYPE "CompetitionKind" AS ENUM ('DOMESTIC_LEAGUE', 'CONTINENTAL_CLUB');

-- CreateEnum
CREATE TYPE "CollectionKind" AS ENUM ('LOCAL_FILE_IMPORT', 'API_SYNC');

-- CreateEnum
CREATE TYPE "CollectionStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "MappingOrigin" AS ENUM ('SEED', 'MANUAL_RESOLUTION');

-- CreateEnum
CREATE TYPE "ResolutionStatus" AS ENUM ('PENDING', 'RESOLVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "KickoffPrecision" AS ENUM ('EXACT_TIME', 'DATE_ONLY');

-- CreateEnum
CREATE TYPE "ScheduleStatus" AS ENUM ('SCHEDULED', 'POSTPONED', 'SUSPENDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ResultKind" AS ENUM ('REGULATION_FINAL', 'ADMINISTRATIVE_AWARD', 'ABANDONED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EligibilityReason" AS ENUM ('REGULAR_RESULT', 'ADMINISTRATIVE_AWARD', 'ABANDONED', 'CANCELLED', 'REPLAYED', 'MANUAL_OVERRIDE');

-- CreateEnum
CREATE TYPE "DecisionOrigin" AS ENUM ('RULE', 'MANUAL');

-- CreateEnum
CREATE TYPE "OperatorKind" AS ENUM ('BOOKMAKER', 'PROVIDER_AGGREGATE');

-- CreateEnum
CREATE TYPE "Market" AS ENUM ('MATCH_RESULT', 'OVER_UNDER_2_5', 'BTTS');

-- CreateEnum
CREATE TYPE "Outcome" AS ENUM ('HOME_WIN', 'DRAW', 'AWAY_WIN', 'OVER', 'UNDER', 'YES', 'NO');

-- CreateEnum
CREATE TYPE "OddsSimultaneity" AS ENUM ('PROVIDER_GROUPED', 'TIMESTAMPED');

-- CreateEnum
CREATE TYPE "DeclaredPricePhase" AS ENUM ('NONE', 'PRE_CLOSING', 'CLOSING');

-- CreateEnum
CREATE TYPE "RunKind" AS ENUM ('BACKTEST', 'PRE_MATCH');

-- CreateEnum
CREATE TYPE "ModelFamily" AS ENUM ('POISSON', 'DIXON_COLES', 'ELO', 'MARKET_REFERENCE');

-- CreateTable
CREATE TABLE "Provider" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Provider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceCollection" (
    "id" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "kind" "CollectionKind" NOT NULL,
    "status" "CollectionStatus" NOT NULL,
    "toolVersion" TEXT NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SourceCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceArtifact" (
    "id" UUID NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "providerId" UUID NOT NULL,
    "mediaType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),
    "publishedAtQuality" "TimestampQuality",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceArtifactCollection" (
    "collectionId" UUID NOT NULL,
    "artifactId" UUID NOT NULL,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL,
    "originalName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceArtifactCollection_pkey" PRIMARY KEY ("collectionId","artifactId")
);

-- CreateTable
CREATE TABLE "Competition" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CompetitionKind" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Competition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Season" (
    "id" UUID NOT NULL,
    "competitionId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Season_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamAffiliation" (
    "id" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "seasonId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TeamAffiliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamAlias" (
    "id" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "alias" TEXT NOT NULL,
    "normalizedAlias" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TeamAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitionAlias" (
    "id" UUID NOT NULL,
    "competitionId" UUID NOT NULL,
    "alias" TEXT NOT NULL,
    "normalizedAlias" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompetitionAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderEntityMapping" (
    "id" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "entityType" "EntityType" NOT NULL,
    "externalId" TEXT NOT NULL,
    "teamId" UUID,
    "competitionId" UUID,
    "seasonId" UUID,
    "matchId" UUID,
    "validFrom" TIMESTAMPTZ(3) NOT NULL,
    "validTo" TIMESTAMPTZ(3),
    "origin" "MappingOrigin" NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProviderEntityMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityResolutionQueue" (
    "id" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "entityType" "EntityType" NOT NULL,
    "externalId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "observedName" TEXT NOT NULL,
    "candidates" JSONB NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "status" "ResolutionStatus" NOT NULL,
    "resolvedMappingId" UUID,
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IdentityResolutionQueue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Match" (
    "id" UUID NOT NULL,
    "seasonId" UUID NOT NULL,
    "stageCode" TEXT NOT NULL,
    "homeTeamId" UUID NOT NULL,
    "awayTeamId" UUID NOT NULL,
    "replaySequence" INTEGER NOT NULL DEFAULT 0,
    "replayOfMatchId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Match_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchScheduleVersion" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "scheduledKickoffAt" TIMESTAMPTZ(3) NOT NULL,
    "kickoffPrecision" "KickoffPrecision" NOT NULL,
    "status" "ScheduleStatus" NOT NULL,
    "isConfirmed" BOOLEAN NOT NULL,
    "isNeutralVenue" BOOLEAN NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),
    "availableAt" TIMESTAMPTZ(3) NOT NULL,
    "availabilityQuality" "TimestampQuality" NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchScheduleVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchResultVersion" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" "ResultKind" NOT NULL,
    "homeGoals" INTEGER,
    "awayGoals" INTEGER,
    "publishedAt" TIMESTAMPTZ(3),
    "resultAvailableAt" TIMESTAMPTZ(3) NOT NULL,
    "resultAvailabilityQuality" "TimestampQuality" NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchResultVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchEligibilityVersion" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "resultVersionId" UUID,
    "eligibleForRating" BOOLEAN NOT NULL,
    "eligibleForGoalModel" BOOLEAN NOT NULL,
    "eligibleForXgModel" BOOLEAN NOT NULL,
    "eligibleForEvaluation" BOOLEAN NOT NULL,
    "reason" "EligibilityReason" NOT NULL,
    "decidedBy" "DecisionOrigin" NOT NULL,
    "ruleVersion" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MatchEligibilityVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOperator" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "OperatorKind" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MarketOperator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketSnapshot" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "operatorId" UUID NOT NULL,
    "market" "Market" NOT NULL,
    "declaredPhase" "DeclaredPricePhase" NOT NULL,
    "simultaneity" "OddsSimultaneity" NOT NULL,
    "quotedAt" TIMESTAMPTZ(3),
    "sourceArtifactId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOutcomePrice" (
    "id" UUID NOT NULL,
    "snapshotId" UUID NOT NULL,
    "outcome" "Outcome" NOT NULL,
    "decimalOdds" DECIMAL(10,4) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketOutcomePrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExperimentManifest" (
    "id" UUID NOT NULL,
    "manifestSha256" CHAR(64) NOT NULL,
    "runKind" "RunKind" NOT NULL,
    "engineVersion" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "configSha256" CHAR(64) NOT NULL,
    "config" JSONB NOT NULL,
    "datasetSha256" CHAR(64) NOT NULL,
    "numberConvention" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExperimentManifest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExperimentManifestArtifact" (
    "manifestId" UUID NOT NULL,
    "artifactId" UUID NOT NULL,

    CONSTRAINT "ExperimentManifestArtifact_pkey" PRIMARY KEY ("manifestId","artifactId")
);

-- CreateTable
CREATE TABLE "Prediction" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "scheduleVersionId" UUID NOT NULL,
    "manifestId" UUID NOT NULL,
    "model" "ModelFamily" NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "decisionAt" TIMESTAMPTZ(3) NOT NULL,
    "lockAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Prediction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PredictionMatchResult" (
    "predictionId" UUID NOT NULL,
    "homeWin" DOUBLE PRECISION NOT NULL,
    "draw" DOUBLE PRECISION NOT NULL,
    "awayWin" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PredictionMatchResult_pkey" PRIMARY KEY ("predictionId")
);

-- CreateTable
CREATE TABLE "PredictionOverUnder25" (
    "predictionId" UUID NOT NULL,
    "over" DOUBLE PRECISION NOT NULL,
    "under" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PredictionOverUnder25_pkey" PRIMARY KEY ("predictionId")
);

-- CreateTable
CREATE TABLE "PredictionBtts" (
    "predictionId" UUID NOT NULL,
    "yes" DOUBLE PRECISION NOT NULL,
    "no" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PredictionBtts_pkey" PRIMARY KEY ("predictionId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Provider_code_key" ON "Provider"("code");

-- CreateIndex
CREATE INDEX "SourceCollection_providerId_startedAt_idx" ON "SourceCollection"("providerId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourceArtifact_sha256_key" ON "SourceArtifact"("sha256");

-- CreateIndex
CREATE INDEX "SourceArtifactCollection_artifactId_collectedAt_idx" ON "SourceArtifactCollection"("artifactId", "collectedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Competition_code_key" ON "Competition"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Season_competitionId_label_key" ON "Season"("competitionId", "label");

-- CreateIndex
CREATE INDEX "TeamAffiliation_seasonId_idx" ON "TeamAffiliation"("seasonId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamAffiliation_teamId_seasonId_key" ON "TeamAffiliation"("teamId", "seasonId");

-- CreateIndex
CREATE INDEX "TeamAlias_normalizedAlias_idx" ON "TeamAlias"("normalizedAlias");

-- CreateIndex
CREATE UNIQUE INDEX "TeamAlias_teamId_normalizedAlias_key" ON "TeamAlias"("teamId", "normalizedAlias");

-- CreateIndex
CREATE INDEX "CompetitionAlias_normalizedAlias_idx" ON "CompetitionAlias"("normalizedAlias");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionAlias_competitionId_normalizedAlias_key" ON "CompetitionAlias"("competitionId", "normalizedAlias");

-- CreateIndex
CREATE INDEX "ProviderEntityMapping_teamId_idx" ON "ProviderEntityMapping"("teamId");

-- CreateIndex
CREATE INDEX "ProviderEntityMapping_competitionId_idx" ON "ProviderEntityMapping"("competitionId");

-- CreateIndex
CREATE INDEX "ProviderEntityMapping_seasonId_idx" ON "ProviderEntityMapping"("seasonId");

-- CreateIndex
CREATE INDEX "ProviderEntityMapping_matchId_idx" ON "ProviderEntityMapping"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderEntityMapping_providerId_entityType_externalId_vali_key" ON "ProviderEntityMapping"("providerId", "entityType", "externalId", "validFrom");

-- CreateIndex
CREATE INDEX "IdentityResolutionQueue_status_idx" ON "IdentityResolutionQueue"("status");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityResolutionQueue_providerId_entityType_externalId_sc_key" ON "IdentityResolutionQueue"("providerId", "entityType", "externalId", "scopeKey");

-- CreateIndex
CREATE INDEX "Match_homeTeamId_idx" ON "Match"("homeTeamId");

-- CreateIndex
CREATE INDEX "Match_awayTeamId_idx" ON "Match"("awayTeamId");

-- CreateIndex
CREATE UNIQUE INDEX "Match_seasonId_stageCode_homeTeamId_awayTeamId_replaySequen_key" ON "Match"("seasonId", "stageCode", "homeTeamId", "awayTeamId", "replaySequence");

-- CreateIndex
CREATE INDEX "MatchScheduleVersion_matchId_availableAt_idx" ON "MatchScheduleVersion"("matchId", "availableAt");

-- CreateIndex
CREATE UNIQUE INDEX "MatchScheduleVersion_matchId_version_key" ON "MatchScheduleVersion"("matchId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "MatchScheduleVersion_matchId_sourceArtifactId_key" ON "MatchScheduleVersion"("matchId", "sourceArtifactId");

-- CreateIndex
CREATE INDEX "MatchResultVersion_resultAvailableAt_idx" ON "MatchResultVersion"("resultAvailableAt");

-- CreateIndex
CREATE UNIQUE INDEX "MatchResultVersion_matchId_version_key" ON "MatchResultVersion"("matchId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "MatchResultVersion_matchId_sourceArtifactId_key" ON "MatchResultVersion"("matchId", "sourceArtifactId");

-- CreateIndex
CREATE UNIQUE INDEX "MatchEligibilityVersion_matchId_version_key" ON "MatchEligibilityVersion"("matchId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "MarketOperator_code_key" ON "MarketOperator"("code");

-- CreateIndex
CREATE INDEX "MarketSnapshot_matchId_market_operatorId_idx" ON "MarketSnapshot"("matchId", "market", "operatorId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketSnapshot_sourceArtifactId_matchId_operatorId_market_d_key" ON "MarketSnapshot"("sourceArtifactId", "matchId", "operatorId", "market", "declaredPhase");

-- CreateIndex
CREATE UNIQUE INDEX "MarketOutcomePrice_snapshotId_outcome_key" ON "MarketOutcomePrice"("snapshotId", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentManifest_manifestSha256_key" ON "ExperimentManifest"("manifestSha256");

-- CreateIndex
CREATE INDEX "ExperimentManifestArtifact_artifactId_idx" ON "ExperimentManifestArtifact"("artifactId");

-- CreateIndex
CREATE INDEX "Prediction_matchId_decisionAt_idx" ON "Prediction"("matchId", "decisionAt");

-- CreateIndex
CREATE UNIQUE INDEX "Prediction_manifestId_matchId_model_scopeKey_decisionAt_key" ON "Prediction"("manifestId", "matchId", "model", "scopeKey", "decisionAt");

-- AddForeignKey
ALTER TABLE "SourceCollection" ADD CONSTRAINT "SourceCollection_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SourceArtifact" ADD CONSTRAINT "SourceArtifact_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SourceArtifactCollection" ADD CONSTRAINT "SourceArtifactCollection_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "SourceCollection"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SourceArtifactCollection" ADD CONSTRAINT "SourceArtifactCollection_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Season" ADD CONSTRAINT "Season_competitionId_fkey" FOREIGN KEY ("competitionId") REFERENCES "Competition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamAffiliation" ADD CONSTRAINT "TeamAffiliation_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamAffiliation" ADD CONSTRAINT "TeamAffiliation_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "TeamAlias" ADD CONSTRAINT "TeamAlias_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CompetitionAlias" ADD CONSTRAINT "CompetitionAlias_competitionId_fkey" FOREIGN KEY ("competitionId") REFERENCES "Competition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProviderEntityMapping" ADD CONSTRAINT "ProviderEntityMapping_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProviderEntityMapping" ADD CONSTRAINT "ProviderEntityMapping_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProviderEntityMapping" ADD CONSTRAINT "ProviderEntityMapping_competitionId_fkey" FOREIGN KEY ("competitionId") REFERENCES "Competition"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProviderEntityMapping" ADD CONSTRAINT "ProviderEntityMapping_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProviderEntityMapping" ADD CONSTRAINT "ProviderEntityMapping_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "IdentityResolutionQueue" ADD CONSTRAINT "IdentityResolutionQueue_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "IdentityResolutionQueue" ADD CONSTRAINT "IdentityResolutionQueue_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "IdentityResolutionQueue" ADD CONSTRAINT "IdentityResolutionQueue_resolvedMappingId_fkey" FOREIGN KEY ("resolvedMappingId") REFERENCES "ProviderEntityMapping"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_homeTeamId_fkey" FOREIGN KEY ("homeTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_awayTeamId_fkey" FOREIGN KEY ("awayTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_replayOfMatchId_fkey" FOREIGN KEY ("replayOfMatchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchScheduleVersion" ADD CONSTRAINT "MatchScheduleVersion_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchScheduleVersion" ADD CONSTRAINT "MatchScheduleVersion_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchResultVersion" ADD CONSTRAINT "MatchResultVersion_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchResultVersion" ADD CONSTRAINT "MatchResultVersion_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchEligibilityVersion" ADD CONSTRAINT "MatchEligibilityVersion_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MatchEligibilityVersion" ADD CONSTRAINT "MatchEligibilityVersion_resultVersionId_fkey" FOREIGN KEY ("resultVersionId") REFERENCES "MatchResultVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MarketSnapshot" ADD CONSTRAINT "MarketSnapshot_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MarketSnapshot" ADD CONSTRAINT "MarketSnapshot_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "MarketOperator"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MarketSnapshot" ADD CONSTRAINT "MarketSnapshot_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MarketOutcomePrice" ADD CONSTRAINT "MarketOutcomePrice_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "MarketSnapshot"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ExperimentManifestArtifact" ADD CONSTRAINT "ExperimentManifestArtifact_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "ExperimentManifest"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ExperimentManifestArtifact" ADD CONSTRAINT "ExperimentManifestArtifact_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_scheduleVersionId_fkey" FOREIGN KEY ("scheduleVersionId") REFERENCES "MatchScheduleVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "ExperimentManifest"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PredictionMatchResult" ADD CONSTRAINT "PredictionMatchResult_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "Prediction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PredictionOverUnder25" ADD CONSTRAINT "PredictionOverUnder25_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "Prediction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PredictionBtts" ADD CONSTRAINT "PredictionBtts_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "Prediction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- =============================================================================================
-- Raw SQL invariants not expressible in Prisma 5 (listed next to each model in schema.prisma).
-- Row-level triggers do not fire on TRUNCATE: truncation stays an explicit administrative act
-- (used only by the integration tests on the dedicated *_test database).
-- =============================================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------------------------
-- CHECK constraints
-- ---------------------------------------------------------------------------------------------

ALTER TABLE "SourceArtifact"
  ADD CONSTRAINT "SourceArtifact_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "SourceArtifact_byteSize_check" CHECK ("byteSize" >= 0),
  ADD CONSTRAINT "SourceArtifact_publishedAt_check" CHECK (
    ("publishedAt" IS NULL) = ("publishedAtQuality" IS NULL)
    AND ("publishedAtQuality" IS NULL OR "publishedAtQuality" <> 'OBSERVED')
  );

ALTER TABLE "Season"
  ADD CONSTRAINT "Season_dates_check" CHECK ("startsOn" <= "endsOn");

ALTER TABLE "ProviderEntityMapping"
  ADD CONSTRAINT "ProviderEntityMapping_target_check" CHECK (
    num_nonnulls("teamId", "competitionId", "seasonId", "matchId") = 1
    AND (
      ("entityType" = 'TEAM' AND "teamId" IS NOT NULL)
      OR ("entityType" = 'COMPETITION' AND "competitionId" IS NOT NULL)
      OR ("entityType" = 'SEASON' AND "seasonId" IS NOT NULL)
      OR ("entityType" = 'MATCH' AND "matchId" IS NOT NULL)
    )
  ),
  ADD CONSTRAINT "ProviderEntityMapping_validity_check" CHECK (
    "validTo" IS NULL OR "validTo" > "validFrom"
  ),
  ADD CONSTRAINT "ProviderEntityMapping_no_overlap" EXCLUDE USING gist (
    "providerId" WITH =,
    "entityType" WITH =,
    "externalId" WITH =,
    tstzrange("validFrom", "validTo", '[)') WITH &&
  );

ALTER TABLE "IdentityResolutionQueue"
  ADD CONSTRAINT "IdentityResolutionQueue_status_check" CHECK (
    ("status" <> 'RESOLVED' OR ("resolvedMappingId" IS NOT NULL AND "resolvedAt" IS NOT NULL))
    AND ("status" <> 'PENDING' OR ("resolvedMappingId" IS NULL AND "resolvedAt" IS NULL))
  );

ALTER TABLE "Match"
  ADD CONSTRAINT "Match_teams_check" CHECK ("homeTeamId" <> "awayTeamId"),
  ADD CONSTRAINT "Match_replay_check" CHECK (
    "replaySequence" >= 0 AND ("replaySequence" = 0) = ("replayOfMatchId" IS NULL)
  );

ALTER TABLE "MatchScheduleVersion"
  ADD CONSTRAINT "MatchScheduleVersion_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "MatchScheduleVersion_published_check" CHECK (
    "availabilityQuality" <> 'PUBLISHED' OR "publishedAt" IS NOT NULL
  );

ALTER TABLE "MatchResultVersion"
  ADD CONSTRAINT "MatchResultVersion_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "MatchResultVersion_goals_check" CHECK (
    ("homeGoals" IS NULL OR "homeGoals" >= 0)
    AND ("awayGoals" IS NULL OR "awayGoals" >= 0)
    AND ("kind" IN ('REGULATION_FINAL', 'ADMINISTRATIVE_AWARD'))
      = ("homeGoals" IS NOT NULL AND "awayGoals" IS NOT NULL)
  ),
  ADD CONSTRAINT "MatchResultVersion_published_check" CHECK (
    "resultAvailabilityQuality" <> 'PUBLISHED' OR "publishedAt" IS NOT NULL
  );

ALTER TABLE "MatchEligibilityVersion"
  ADD CONSTRAINT "MatchEligibilityVersion_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "MatchEligibilityVersion_manual_note_check" CHECK (
    "decidedBy" <> 'MANUAL' OR "note" IS NOT NULL
  );

ALTER TABLE "MarketSnapshot"
  ADD CONSTRAINT "MarketSnapshot_simultaneity_check" CHECK (
    ("simultaneity" = 'TIMESTAMPED') = ("quotedAt" IS NOT NULL)
  );

ALTER TABLE "MarketOutcomePrice"
  ADD CONSTRAINT "MarketOutcomePrice_decimalOdds_check" CHECK ("decimalOdds" > 1);

ALTER TABLE "Prediction"
  ADD CONSTRAINT "Prediction_lock_check" CHECK ("decisionAt" < "lockAt");

-- NaN compares greater than every number in PostgreSQL, so "<= 1" also rejects NaN.
ALTER TABLE "PredictionMatchResult"
  ADD CONSTRAINT "PredictionMatchResult_probabilities_check" CHECK (
    "homeWin" > 0 AND "homeWin" <= 1
    AND "draw" > 0 AND "draw" <= 1
    AND "awayWin" > 0 AND "awayWin" <= 1
    AND abs("homeWin" + "draw" + "awayWin" - 1) <= 1e-9
  );

ALTER TABLE "PredictionOverUnder25"
  ADD CONSTRAINT "PredictionOverUnder25_probabilities_check" CHECK (
    "over" > 0 AND "over" <= 1
    AND "under" > 0 AND "under" <= 1
    AND abs("over" + "under" - 1) <= 1e-9
  );

ALTER TABLE "PredictionBtts"
  ADD CONSTRAINT "PredictionBtts_probabilities_check" CHECK (
    "yes" > 0 AND "yes" <= 1
    AND "no" > 0 AND "no" <= 1
    AND abs("yes" + "no" - 1) <= 1e-9
  );

-- ---------------------------------------------------------------------------------------------
-- Immutable history: reject UPDATE and DELETE
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION engine_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'engine: % on immutable table "%" is forbidden', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER "SourceArtifact_immutable" BEFORE UPDATE OR DELETE ON "SourceArtifact"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "SourceArtifactCollection_immutable" BEFORE UPDATE OR DELETE ON "SourceArtifactCollection"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MatchScheduleVersion_immutable" BEFORE UPDATE OR DELETE ON "MatchScheduleVersion"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MatchResultVersion_immutable" BEFORE UPDATE OR DELETE ON "MatchResultVersion"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MatchEligibilityVersion_immutable" BEFORE UPDATE OR DELETE ON "MatchEligibilityVersion"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MarketSnapshot_immutable" BEFORE UPDATE OR DELETE ON "MarketSnapshot"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MarketOutcomePrice_immutable" BEFORE UPDATE OR DELETE ON "MarketOutcomePrice"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "ExperimentManifest_immutable" BEFORE UPDATE OR DELETE ON "ExperimentManifest"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "ExperimentManifestArtifact_immutable" BEFORE UPDATE OR DELETE ON "ExperimentManifestArtifact"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "Prediction_immutable" BEFORE UPDATE OR DELETE ON "Prediction"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "PredictionMatchResult_immutable" BEFORE UPDATE OR DELETE ON "PredictionMatchResult"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "PredictionOverUnder25_immutable" BEFORE UPDATE OR DELETE ON "PredictionOverUnder25"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "PredictionBtts_immutable" BEFORE UPDATE OR DELETE ON "PredictionBtts"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();

-- ---------------------------------------------------------------------------------------------
-- Cross-table consistency (parents are immutable, so insert-time checks cannot be invalidated)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION engine_check_artifact_collection() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  artifact_provider uuid;
  artifact_collected_at timestamptz;
  collection_provider uuid;
BEGIN
  SELECT "providerId", "collectedAt" INTO artifact_provider, artifact_collected_at
    FROM "SourceArtifact" WHERE "id" = NEW."artifactId";
  SELECT "providerId" INTO collection_provider
    FROM "SourceCollection" WHERE "id" = NEW."collectionId";
  IF artifact_provider IS DISTINCT FROM collection_provider THEN
    RAISE EXCEPTION 'engine: collection and artifact providers differ'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."collectedAt" < artifact_collected_at THEN
    RAISE EXCEPTION 'engine: collection instant precedes the artifact first collection'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "SourceArtifactCollection_consistency" BEFORE INSERT ON "SourceArtifactCollection"
  FOR EACH ROW EXECUTE FUNCTION engine_check_artifact_collection();

-- SourceArtifact.collectedAt must equal its earliest collection: combined with the check above,
-- a collection at exactly collectedAt must exist when the transaction commits.
CREATE FUNCTION engine_check_artifact_first_collection() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "SourceArtifactCollection"
    WHERE "artifactId" = NEW."id" AND "collectedAt" = NEW."collectedAt"
  ) THEN
    RAISE EXCEPTION 'engine: artifact % has no collection at its collectedAt', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "SourceArtifact_first_collection" AFTER INSERT ON "SourceArtifact"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION engine_check_artifact_first_collection();

CREATE FUNCTION engine_check_eligibility_result() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."resultVersionId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "MatchResultVersion"
    WHERE "id" = NEW."resultVersionId" AND "matchId" = NEW."matchId"
  ) THEN
    RAISE EXCEPTION 'engine: eligibility result version belongs to another match'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "MatchEligibilityVersion_consistency" BEFORE INSERT ON "MatchEligibilityVersion"
  FOR EACH ROW EXECUTE FUNCTION engine_check_eligibility_result();

CREATE FUNCTION engine_check_outcome_market() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  snapshot_market "Market";
BEGIN
  SELECT "market" INTO snapshot_market FROM "MarketSnapshot" WHERE "id" = NEW."snapshotId";
  IF NOT (
    (snapshot_market = 'MATCH_RESULT' AND NEW."outcome" IN ('HOME_WIN', 'DRAW', 'AWAY_WIN'))
    OR (snapshot_market = 'OVER_UNDER_2_5' AND NEW."outcome" IN ('OVER', 'UNDER'))
    OR (snapshot_market = 'BTTS' AND NEW."outcome" IN ('YES', 'NO'))
  ) THEN
    RAISE EXCEPTION 'engine: outcome % does not belong to market %', NEW."outcome", snapshot_market
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "MarketOutcomePrice_consistency" BEFORE INSERT ON "MarketOutcomePrice"
  FOR EACH ROW EXECUTE FUNCTION engine_check_outcome_market();

CREATE FUNCTION engine_check_prediction_schedule() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "MatchScheduleVersion"
    WHERE "id" = NEW."scheduleVersionId" AND "matchId" = NEW."matchId"
  ) THEN
    RAISE EXCEPTION 'engine: prediction schedule version belongs to another match'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Prediction_consistency" BEFORE INSERT ON "Prediction"
  FOR EACH ROW EXECUTE FUNCTION engine_check_prediction_schedule();

CREATE FUNCTION engine_check_prediction_has_market() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PredictionMatchResult" WHERE "predictionId" = NEW."id")
     AND NOT EXISTS (SELECT 1 FROM "PredictionOverUnder25" WHERE "predictionId" = NEW."id")
     AND NOT EXISTS (SELECT 1 FROM "PredictionBtts" WHERE "predictionId" = NEW."id") THEN
    RAISE EXCEPTION 'engine: prediction % has no market probabilities', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Prediction_has_market" AFTER INSERT ON "Prediction"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION engine_check_prediction_has_market();
