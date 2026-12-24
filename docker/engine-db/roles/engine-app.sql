-- Restricted role for the engine commands. Not a superuser, owns nothing: it can neither disable
-- the immutability triggers nor TRUNCATE around them. Migrations keep using the owner role.
-- Idempotent. Apply by hand, as the owner, after a recent backup: see docs/engine-app-role.md.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'engine_app') THEN
    CREATE ROLE engine_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO engine_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO engine_app;
REVOKE INSERT, UPDATE ON "_prisma_migrations" FROM engine_app;
-- The only deletion of the engine: removing a news text and its extracted events.
GRANT DELETE ON "NewsDocument", "NewsExtraction", "NewsEvent" TO engine_app;
-- Tables created by later migrations, when they run with the role applying this file.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO engine_app;
