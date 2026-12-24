-- Catches up with prisma/schema.prisma, which had moved ahead of the migrations.
-- DATA LOSS, back up first: "Round"."stage", "Round"."startDate", "Round"."endDate" and
-- "Team"."updatedAt" are dropped, as the schema no longer has them.
-- Fails without changing anything if "Competition"."code" holds duplicates.

-- DropIndex
DROP INDEX "Match_seasonId_homeTeamId_awayTeamId_startsAt_key";

-- DropIndex
DROP INDEX "Odds_matchId_book_sampledAt_idx";

-- DropIndex
DROP INDEX "Round_seasonId_idx";

-- AlterTable
ALTER TABLE "Competition" ADD COLUMN     "afLeagueId" INTEGER;

-- AlterTable: existing rows are carried over to the new columns before the old ones are dropped
ALTER TABLE "FixtureChangeLog" ADD COLUMN "type" TEXT,
ADD COLUMN "from" TIMESTAMP(3),
ADD COLUMN "to" TIMESTAMP(3),
ADD COLUMN "note" TEXT;

UPDATE "FixtureChangeLog" SET
  "type" = "changeType"::text,
  "from" = "prevStartsAt",
  "to" = "newStartsAt",
  "note" = nullif(concat_ws(' | ',
    "reason",
    CASE WHEN "prevVenue" IS NOT NULL OR "newVenue" IS NOT NULL
      THEN concat('venue: ', coalesce("prevVenue", '?'), ' -> ', coalesce("newVenue", '?')) END,
    "sourceUrl"), '');

ALTER TABLE "FixtureChangeLog" ALTER COLUMN "type" SET NOT NULL,
DROP COLUMN "changeType",
DROP COLUMN "prevStartsAt",
DROP COLUMN "newStartsAt",
DROP COLUMN "prevVenue",
DROP COLUMN "newVenue",
DROP COLUMN "reason",
DROP COLUMN "sourceUrl";

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "afFixtureId" INTEGER;

-- AlterTable
ALTER TABLE "Round" DROP COLUMN "endDate",
DROP COLUMN "stage",
DROP COLUMN "startDate";

-- AlterTable
ALTER TABLE "Season" ADD COLUMN     "afSeasonYear" INTEGER;

-- AlterTable
ALTER TABLE "Team" DROP COLUMN "updatedAt",
ADD COLUMN     "afTeamId" INTEGER;

-- CreateTable
CREATE TABLE "Player" (
    "id" SERIAL NOT NULL,
    "afPlayerId" INTEGER,
    "name" TEXT NOT NULL,
    "position" TEXT,
    "nationality" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Player_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamPlayerSeason" (
    "id" SERIAL NOT NULL,
    "teamId" INTEGER NOT NULL,
    "playerId" INTEGER NOT NULL,
    "seasonId" INTEGER NOT NULL,
    "shirtNo" INTEGER,

    CONSTRAINT "TeamPlayerSeason_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlayerImpact" (
    "id" SERIAL NOT NULL,
    "teamId" INTEGER NOT NULL,
    "seasonId" INTEGER NOT NULL,
    "playerId" INTEGER NOT NULL,
    "span" TEXT NOT NULL,
    "minutes" DOUBLE PRECISION NOT NULL,
    "starts" INTEGER NOT NULL,
    "goalInv" DOUBLE PRECISION NOT NULL,
    "impact" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlayerImpact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Player_afPlayerId_key" ON "Player"("afPlayerId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamPlayerSeason_teamId_playerId_seasonId_key" ON "TeamPlayerSeason"("teamId", "playerId", "seasonId");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerImpact_teamId_seasonId_playerId_span_key" ON "PlayerImpact"("teamId", "seasonId", "playerId", "span");

-- CreateIndex
CREATE UNIQUE INDEX "Competition_code_key" ON "Competition"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Competition_afLeagueId_key" ON "Competition"("afLeagueId");

-- CreateIndex
CREATE UNIQUE INDEX "Match_afFixtureId_key" ON "Match"("afFixtureId");

-- CreateIndex
CREATE INDEX "Odds_matchId_sampledAt_idx" ON "Odds"("matchId", "sampledAt");

-- CreateIndex
CREATE UNIQUE INDEX "Team_afTeamId_key" ON "Team"("afTeamId");

-- AddForeignKey
ALTER TABLE "TeamPlayerSeason" ADD CONSTRAINT "TeamPlayerSeason_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamPlayerSeason" ADD CONSTRAINT "TeamPlayerSeason_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamPlayerSeason" ADD CONSTRAINT "TeamPlayerSeason_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerImpact" ADD CONSTRAINT "PlayerImpact_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerImpact" ADD CONSTRAINT "PlayerImpact_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerImpact" ADD CONSTRAINT "PlayerImpact_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

