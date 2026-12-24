-- Stage 2 (spec 9.1, issue #12): archive the two consensus series under their own model
-- families instead of POISSON. Additive enum change only: no table, trigger or row is touched.
ALTER TYPE "ModelFamily" ADD VALUE 'CONSENSUS_INDEPENDENT';
ALTER TYPE "ModelFamily" ADD VALUE 'CONSENSUS_WITH_MARKET';
