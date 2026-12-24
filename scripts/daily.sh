#!/usr/bin/env bash
# Daily engine run: backup, sync, predictions, report. Stops at the first failure with a non-zero
# exit code. Installs nothing and schedules nothing. predict-upcoming keeps its own guards.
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

if [ -n "${ENGINE_BACKUP_DIR:-}" ]; then
  run backup scripts/engine-backup.sh
else
  echo 'daily: no backup, ENGINE_BACKUP_DIR is not set' >&2
fi
run sync npm run --silent engine:sync-fixtures
run predict npm run --silent engine:predict-upcoming
run report npm run --silent engine:report
echo "daily: $(date -u +%Y-%m-%dT%H:%M:%SZ) done"
