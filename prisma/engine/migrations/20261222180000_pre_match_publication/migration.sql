-- Pre-match publication guards (additive: two trigger functions, two triggers; no table change).
--
-- 1. Every new schedule version locks its Match row first. Schedule synchronisation and
--    pre-match publication therefore serialize on the same row lock (SELECT ... FOR UPDATE).
-- 2. A prediction under a PRE_MATCH manifest is rejected by the database itself when:
--    - its schedule version is not the latest version of the match (stale schedule);
--    - the schedule is not publishable (not SCHEDULED, not confirmed, or date-only kickoff);
--    - lockAt is after the scheduled kickoff;
--    - clock_timestamp() >= lockAt (database clock, strict).
--    This is the last line of defence behind the application check; BACKTEST manifests
--    (historical decisions) are not affected.

CREATE FUNCTION engine_lock_match_before_schedule_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "Match" WHERE "id" = NEW."matchId" FOR UPDATE;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "MatchScheduleVersion_lock_match" BEFORE INSERT ON "MatchScheduleVersion"
  FOR EACH ROW EXECUTE FUNCTION engine_lock_match_before_schedule_version();

CREATE FUNCTION engine_guard_pre_match_publication() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  run_kind "RunKind";
  latest RECORD;
BEGIN
  SELECT "runKind" INTO run_kind FROM "ExperimentManifest" WHERE "id" = NEW."manifestId";
  IF run_kind IS DISTINCT FROM 'PRE_MATCH' THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM "Match" WHERE "id" = NEW."matchId" FOR UPDATE;
  SELECT "id", "scheduledKickoffAt", "kickoffPrecision", "status", "isConfirmed"
    INTO latest
    FROM "MatchScheduleVersion"
    WHERE "matchId" = NEW."matchId"
    ORDER BY "version" DESC
    LIMIT 1;
  IF latest."id" IS DISTINCT FROM NEW."scheduleVersionId" THEN
    RAISE EXCEPTION 'engine: pre-match prediction on a stale schedule version'
      USING ERRCODE = 'check_violation';
  END IF;
  IF latest."status" <> 'SCHEDULED' OR NOT latest."isConfirmed"
     OR latest."kickoffPrecision" <> 'EXACT_TIME' THEN
    RAISE EXCEPTION 'engine: pre-match prediction on a non-publishable schedule'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."lockAt" > latest."scheduledKickoffAt" THEN
    RAISE EXCEPTION 'engine: pre-match lockAt after kickoff'
      USING ERRCODE = 'check_violation';
  END IF;
  IF clock_timestamp() >= NEW."lockAt" THEN
    RAISE EXCEPTION 'engine: pre-match publication at or after lockAt'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Prediction_pre_match_guard" BEFORE INSERT ON "Prediction"
  FOR EACH ROW EXECUTE FUNCTION engine_guard_pre_match_publication();
