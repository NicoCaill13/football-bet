-- PROPOSAL, not a migration: `engine:migrate:deploy` never reads this file. It becomes one only
-- after an explicit authorisation (docs/api-football-storage.md).
-- Additive: no existing table, type, function or row is modified.
-- Rollback: api-football-storage.rollback.sql

-- Team xG of a match. No row when the provider gives none: never zero, never one side only.
CREATE TABLE "MatchExpectedGoals" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    -- As declared by the provider, UNKNOWN when it declares none.
    "methodVersion" TEXT NOT NULL,
    "homeExpectedGoals" DECIMAL(6,3) NOT NULL,
    "awayExpectedGoals" DECIMAL(6,3) NOT NULL,
    "availableAt" TIMESTAMPTZ(3) NOT NULL,
    "availabilityQuality" "TimestampQuality" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MatchExpectedGoals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MatchExpectedGoals_not_negative" CHECK ("homeExpectedGoals" >= 0 AND "awayExpectedGoals" >= 0),
    CONSTRAINT "MatchExpectedGoals_method_named" CHECK (length(btrim("methodVersion")) > 0)
);

-- First red card of each team. The row means that the events were delivered: NULL is "no red
-- card", and a missing row is "not known".
CREATE TABLE "MatchDismissals" (
    "id" UUID NOT NULL,
    "matchId" UUID NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "homeFirstRedMinute" INTEGER,
    "awayFirstRedMinute" INTEGER,
    "availableAt" TIMESTAMPTZ(3) NOT NULL,
    "availabilityQuality" "TimestampQuality" NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MatchDismissals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MatchDismissals_minutes" CHECK ("homeFirstRedMinute" BETWEEN 0 AND 90 AND "awayFirstRedMinute" BETWEEN 0 AND 90)
);

-- Calendar of cups and European competitions the engine does not hold as matches. One row per
-- followed team, without its opponent nor any score: it can feed no rating and no goal model.
CREATE TABLE "TeamCalendarEntry" (
    "id" UUID NOT NULL,
    "teamId" UUID NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "providerFixtureId" TEXT NOT NULL,
    "providerCompetitionId" TEXT NOT NULL,
    "seasonLabel" TEXT NOT NULL,
    "kickoffAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeamCalendarEntry_pkey" PRIMARY KEY ("id")
);

-- Proof that the full calendar of one competition season was read. Without it, "no entry" is
-- "not known", not "no match".
CREATE TABLE "CalendarCoverage" (
    "id" UUID NOT NULL,
    "sourceArtifactId" UUID NOT NULL,
    "providerCompetitionId" TEXT NOT NULL,
    "seasonLabel" TEXT NOT NULL,
    "playedFixtures" INTEGER NOT NULL,
    -- Entries are complete for kickoffs strictly before this instant.
    "completeBefore" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CalendarCoverage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CalendarCoverage_fixtures" CHECK ("playedFixtures" >= 0)
);

CREATE UNIQUE INDEX "MatchExpectedGoals_matchId_sourceArtifactId_key" ON "MatchExpectedGoals"("matchId", "sourceArtifactId");
CREATE UNIQUE INDEX "MatchDismissals_matchId_sourceArtifactId_key" ON "MatchDismissals"("matchId", "sourceArtifactId");
CREATE UNIQUE INDEX "TeamCalendarEntry_teamId_fixture_artifact_key" ON "TeamCalendarEntry"("teamId", "providerFixtureId", "sourceArtifactId");
CREATE INDEX "TeamCalendarEntry_teamId_kickoffAt_idx" ON "TeamCalendarEntry"("teamId", "kickoffAt");
CREATE UNIQUE INDEX "CalendarCoverage_competition_season_artifact_key" ON "CalendarCoverage"("providerCompetitionId", "seasonLabel", "sourceArtifactId");

ALTER TABLE "MatchExpectedGoals"
  ADD CONSTRAINT "MatchExpectedGoals_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "MatchExpectedGoals_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "MatchDismissals"
  ADD CONSTRAINT "MatchDismissals_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "MatchDismissals_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "TeamCalendarEntry"
  ADD CONSTRAINT "TeamCalendarEntry_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT "TeamCalendarEntry_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "CalendarCoverage"
  ADD CONSTRAINT "CalendarCoverage_sourceArtifactId_fkey" FOREIGN KEY ("sourceArtifactId") REFERENCES "SourceArtifact"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TRIGGER "MatchExpectedGoals_immutable" BEFORE UPDATE OR DELETE ON "MatchExpectedGoals"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "MatchDismissals_immutable" BEFORE UPDATE OR DELETE ON "MatchDismissals"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "TeamCalendarEntry_immutable" BEFORE UPDATE OR DELETE ON "TeamCalendarEntry"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "CalendarCoverage_immutable" BEFORE UPDATE OR DELETE ON "CalendarCoverage"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
