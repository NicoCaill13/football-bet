-- Rollback of api-football-storage.sql. DESTRUCTIVE for these four tables only: back up first.
BEGIN;
DROP TABLE "CalendarCoverage";
DROP TABLE "TeamCalendarEntry";
DROP TABLE "MatchDismissals";
DROP TABLE "MatchExpectedGoals";
COMMIT;
