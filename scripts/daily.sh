#!/usr/bin/env bash
# Daily engine run: sync, predictions, backup, report. Stops at the first failure with a non-zero
# exit code; only a failed prediction run is still backed up first, and odds are still read after it. Installs nothing and schedules
# nothing. predict-upcoming keeps its own guards.
# The backup runs only when ENGINE_BACKUP_DIR is set (see docs/engine-backup.md).
set -euo pipefail
cd "$(dirname "$0")/.."

step='start'
trap 'code=$?; [ "$code" -eq 0 ] || echo "daily: FAILED at $step (exit $code)" >&2' EXIT
run() {
  step=$1
  shift
  echo "daily: $(date -u +%Y-%m-%dT%H:%M:%SZ) $step"
  "$@"
}

# On a server, compose.yml sits next to scripts/ and the code comes from the published image.
engine() {
  if [ -f compose.yml ]; then
    docker compose run --rm -T engine node "dist/interfaces/cli/$1.js"
  else
    npm run --silent "engine:$1"
  fi
}

run sync engine sync-fixtures
predict_code=0
run predict engine predict-upcoming || predict_code=$?

# A failed run may already have published predictions, which cannot be recomputed later: they are
# saved in all cases, before the report.
if [ -n "${ENGINE_BACKUP_DIR:-}" ]; then
  run backup scripts/engine-backup.sh
else
  echo 'daily: no backup, ENGINE_BACKUP_DIR is not set' >&2
fi

# One odds reading a day, by the 08:00 UTC run, only where the provider key is set. After the
# backup, so that it can neither delay nor block it: its failure is raised at the very end.
odds_code=0
if [ -n "${API_FOOTBALL_KEY:-}" ] && [ "$(date -u +%H)" -ge 8 ]; then
  run odds engine collect-odds || odds_code=$?
fi
if [ "$predict_code" -ne 0 ]; then
  step='predict'
  exit "$predict_code"
fi
run report engine report
if [ "$odds_code" -ne 0 ]; then
  step='odds'
  exit "$odds_code"
fi
echo "daily: $(date -u +%Y-%m-%dT%H:%M:%SZ) done"
