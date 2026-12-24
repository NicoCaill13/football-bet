#!/usr/bin/env bash
# Restores a dump into a throwaway container and compares every table (row count and content
# fingerprint) with the live engine database, which is only read. Differences are expected when
# the database changed after the dump.
# Usage: engine-verify-backup.sh <file.dump>
set -euo pipefail

fail() { echo "engine-verify-backup: $1" >&2; exit 1; }

[ $# -eq 1 ] && [ -f "$1" ] || fail 'usage: engine-verify-backup.sh <file.dump>'
live=${ENGINE_DB_CONTAINER:-football-bet-engine-db}
name="engine-restore-check-$$"
work=$(mktemp -d)
trap 'docker rm -f "$name" > /dev/null 2>&1 || true; rm -rf "$work"' EXIT

if [ -f "$1.sha256" ]; then
  (cd "$(dirname "$1")" && shasum -a 256 -c "$(basename "$1").sha256" > /dev/null) || fail 'checksum mismatch.'
fi

docker run -d --name "$name" --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=check -e POSTGRES_PASSWORD=check -e POSTGRES_DB=check postgres:16-alpine > /dev/null
for _ in $(seq 60); do
  docker exec "$name" pg_isready -h 127.0.0.1 -U check -d check > /dev/null 2>&1 && break
  sleep 0.5
done
docker exec -i "$name" pg_restore -U check -d check --no-owner --no-privileges --exit-on-error < "$1"

fingerprints() {
  docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c timezone=UTC' "$1" \
    sh -c 'psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT format('SELECT %L, count(*), coalesce(sum(hashtextextended(t::text, 0)), 0) FROM %I.%I t',
              tablename, schemaname, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename COLLATE "C"
\gexec
SQL
}
fingerprints "$name" > "$work/restored"
fingerprints "$live" > "$work/live"
[ -s "$work/restored" ] || fail 'the restored database has no table.'

if ! diff "$work/live" "$work/restored"; then
  fail 'restored, but different from the live database (table|rows|fingerprint above).'
fi
echo "Restored: $(wc -l < "$work/restored" | tr -d ' ') tables identical to the live database."
