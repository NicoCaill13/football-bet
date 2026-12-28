-- Rollback of 20261228100000_api_football_storage. DESTRUCTIVE for these four tables only: back up first.
BEGIN;
DROP TABLE "CalendarCoverage";
DROP TABLE "TeamCalendarEntry";
DROP TABLE "MatchDismissals";
DROP TABLE "MatchExpectedGoals";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261228100000_api_football_storage';
COMMIT;
