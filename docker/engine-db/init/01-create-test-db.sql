-- Runs once, on first initialisation of the engine-db volume.
-- Dedicated database for integration tests, which truncate their tables.
CREATE DATABASE engine_test;
