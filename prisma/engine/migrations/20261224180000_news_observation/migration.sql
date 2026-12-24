-- News, observation only. Additive: no existing table, type, function or row is modified.
-- Rollback: prisma/engine/rollback/20261224180000_news_observation.sql

-- CreateEnum
CREATE TYPE "NewsSourceKind" AS ENUM ('CLUB_STATEMENT', 'LEAGUE_STATEMENT');

-- CreateEnum
CREATE TYPE "NewsRightsBasis" AS ENUM ('OWN_NOTE', 'TERMS_ALLOW', 'WRITTEN_PERMISSION');

-- CreateEnum
CREATE TYPE "NewsExtractionStatus" AS ENUM ('COMPLETED', 'UNSUPPORTED_LANGUAGE');

-- CreateEnum
CREATE TYPE "NewsCategory" AS ENUM ('INJURY', 'SUSPENSION', 'UNSPECIFIED');

-- CreateEnum
CREATE TYPE "NewsStatus" AS ENUM ('OUT', 'DOUBTFUL', 'AVAILABLE');

-- CreateEnum
CREATE TYPE "NewsLinkOutcome" AS ENUM ('LINKED', 'NO_SIGNAL', 'NO_CANDIDATE', 'SEVERAL_CANDIDATES');

-- CreateEnum
CREATE TYPE "NewsExpiryRule" AS ENUM ('STATED_DATE', 'STATED_DURATION', 'MATCH_KICKOFF', 'STATED_DAY', 'NEXT_KNOWN_MATCH', 'DEFAULT_VALIDITY');

-- CreateEnum
CREATE TYPE "NewsRemovalScope" AS ENUM ('TEXT_ONLY', 'TEXT_AND_FACTS');

-- CreateEnum
CREATE TYPE "NewsRemovalReason" AS ENUM ('RIGHTS', 'PRIVACY', 'MISTAKE');

-- CreateTable
CREATE TABLE "NewsDocument" (
    "id" UUID NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "issuerTeamId" UUID NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "sourceKind" "NewsSourceKind" NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL,
    "language" CHAR(2) NOT NULL,
    "rightsBasis" "NewsRightsBasis" NOT NULL,
    "rightsReference" TEXT,
    "rightsCheckedOn" DATE,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsExtraction" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "extractorVersion" TEXT NOT NULL,
    "status" "NewsExtractionStatus" NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsExtraction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsEvent" (
    "id" UUID NOT NULL,
    "extractionId" UUID NOT NULL,
    "playerName" TEXT NOT NULL,
    "category" "NewsCategory" NOT NULL,
    "status" "NewsStatus" NOT NULL,
    "evidenceStart" INTEGER NOT NULL,
    "evidenceEnd" INTEGER NOT NULL,
    "evidenceSha256" CHAR(64) NOT NULL,
    "linkOutcome" "NewsLinkOutcome" NOT NULL,
    "scheduleVersionId" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "expiryRule" "NewsExpiryRule" NOT NULL,
    "expiryQuality" "TimestampQuality" NOT NULL,

    CONSTRAINT "NewsEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsRemoval" (
    "sha256" CHAR(64) NOT NULL,
    "scope" "NewsRemovalScope" NOT NULL,
    "reason" "NewsRemovalReason" NOT NULL,
    "removedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsRemoval_pkey" PRIMARY KEY ("sha256","scope")
);

-- CreateIndex
CREATE UNIQUE INDEX "NewsDocument_sha256_issuerTeamId_sourceUrl_key" ON "NewsDocument"("sha256", "issuerTeamId", "sourceUrl");

-- CreateIndex
CREATE UNIQUE INDEX "NewsExtraction_documentId_extractorVersion_key" ON "NewsExtraction"("documentId", "extractorVersion");

-- CreateIndex
CREATE INDEX "NewsEvent_extractionId_idx" ON "NewsEvent"("extractionId");

-- AddForeignKey
ALTER TABLE "NewsDocument" ADD CONSTRAINT "NewsDocument_issuerTeamId_fkey" FOREIGN KEY ("issuerTeamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NewsExtraction" ADD CONSTRAINT "NewsExtraction_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "NewsDocument"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NewsEvent" ADD CONSTRAINT "NewsEvent_extractionId_fkey" FOREIGN KEY ("extractionId") REFERENCES "NewsExtraction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NewsEvent" ADD CONSTRAINT "NewsEvent_scheduleVersionId_fkey" FOREIGN KEY ("scheduleVersionId") REFERENCES "MatchScheduleVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ---------------------------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------------------------

ALTER TABLE "NewsDocument"
  ADD CONSTRAINT "NewsDocument_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "NewsDocument_byteSize_positive" CHECK ("byteSize" > 0),
  ADD CONSTRAINT "NewsDocument_published_before_collected" CHECK ("publishedAt" <= "collectedAt"),
  ADD CONSTRAINT "NewsDocument_rights_documented" CHECK (
    ("rightsBasis" = 'OWN_NOTE') = ("rightsReference" IS NULL)
    AND ("rightsBasis" = 'OWN_NOTE') = ("rightsCheckedOn" IS NULL)
  );

ALTER TABLE "NewsEvent"
  ADD CONSTRAINT "NewsEvent_evidence_range" CHECK ("evidenceStart" >= 0 AND "evidenceEnd" > "evidenceStart"),
  ADD CONSTRAINT "NewsEvent_evidence_sha256_format" CHECK ("evidenceSha256" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "NewsEvent_expiry_not_observed" CHECK ("expiryQuality" <> 'OBSERVED'),
  ADD CONSTRAINT "NewsEvent_link_consistent" CHECK (
    ("linkOutcome" = 'LINKED') = ("scheduleVersionId" IS NOT NULL)
  );

ALTER TABLE "NewsRemoval"
  ADD CONSTRAINT "NewsRemoval_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- ---------------------------------------------------------------------------------------------
-- Database clock: the caller never chooses when a fact was recorded
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION news_stamp_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "NewsRemoval" WHERE "sha256" = NEW."sha256") THEN
    RAISE EXCEPTION 'news: text % was removed', NEW."sha256" USING ERRCODE = 'check_violation';
  END IF;
  NEW."collectedAt" := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE FUNCTION news_stamp_extraction() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."recordedAt" := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE FUNCTION news_stamp_removal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW."removedAt" := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER "NewsDocument_stamp" BEFORE INSERT ON "NewsDocument"
  FOR EACH ROW EXECUTE FUNCTION news_stamp_document();
CREATE TRIGGER "NewsExtraction_stamp" BEFORE INSERT ON "NewsExtraction"
  FOR EACH ROW EXECUTE FUNCTION news_stamp_extraction();
CREATE TRIGGER "NewsRemoval_stamp" BEFORE INSERT ON "NewsRemoval"
  FOR EACH ROW EXECUTE FUNCTION news_stamp_removal();

-- ---------------------------------------------------------------------------------------------
-- Immutable rows. DELETE is allowed only once a TEXT_AND_FACTS removal of the text is recorded
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION news_guard_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  digest char(64);
BEGIN
  IF TG_TABLE_NAME = 'NewsDocument' THEN
    digest := OLD."sha256";
  ELSIF TG_TABLE_NAME = 'NewsExtraction' THEN
    SELECT d."sha256" INTO digest FROM "NewsDocument" d WHERE d."id" = OLD."documentId";
  ELSE
    SELECT d."sha256" INTO digest FROM "NewsExtraction" x
      JOIN "NewsDocument" d ON d."id" = x."documentId" WHERE x."id" = OLD."extractionId";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "NewsRemoval" WHERE "sha256" = digest AND "scope" = 'TEXT_AND_FACTS'
  ) THEN
    RAISE EXCEPTION 'news: DELETE on "%" without a recorded removal is forbidden', TG_TABLE_NAME
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER "NewsDocument_immutable" BEFORE UPDATE ON "NewsDocument"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "NewsExtraction_immutable" BEFORE UPDATE ON "NewsExtraction"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "NewsEvent_immutable" BEFORE UPDATE ON "NewsEvent"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();
CREATE TRIGGER "NewsRemoval_immutable" BEFORE UPDATE OR DELETE ON "NewsRemoval"
  FOR EACH ROW EXECUTE FUNCTION engine_reject_mutation();

CREATE TRIGGER "NewsDocument_guard_delete" BEFORE DELETE ON "NewsDocument"
  FOR EACH ROW EXECUTE FUNCTION news_guard_delete();
CREATE TRIGGER "NewsExtraction_guard_delete" BEFORE DELETE ON "NewsExtraction"
  FOR EACH ROW EXECUTE FUNCTION news_guard_delete();
CREATE TRIGGER "NewsEvent_guard_delete" BEFORE DELETE ON "NewsEvent"
  FOR EACH ROW EXECUTE FUNCTION news_guard_delete();
