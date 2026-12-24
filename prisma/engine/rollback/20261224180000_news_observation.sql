-- Manual rollback of 20261224180000_news_observation. DESTRUCTIVE for the news archive only:
-- take a dump first. No shared table holds any news row, so nothing else is left behind.
BEGIN;
DROP TABLE "NewsEvent", "NewsExtraction", "NewsDocument", "NewsRemoval";
DROP FUNCTION news_stamp_document(), news_stamp_extraction(), news_stamp_removal(), news_guard_delete();
DROP TYPE "NewsSourceKind", "NewsRightsBasis", "NewsExtractionStatus", "NewsCategory", "NewsStatus",
  "NewsLinkOutcome", "NewsExpiryRule", "NewsRemovalScope", "NewsRemovalReason";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261224180000_news_observation';
COMMIT;
