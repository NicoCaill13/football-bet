#!/usr/bin/env bash
# Installs or updates a server from this machine: sends the few files it needs, as committed, and
# runs deploy/install.sh there. The engine itself comes from the published image.
# Usage: server-setup.sh <ssh host>
set -euo pipefail
cd "$(dirname "$0")/.."

[ $# -eq 1 ] || { echo 'usage: server-setup.sh <ssh host>' >&2; exit 1; }
files=(deploy scripts/daily.sh scripts/engine-backup.sh scripts/engine-verify-backup.sh scripts/notify-run.sh)
[ -z "$(git status --porcelain -- "${files[@]}")" ] || { echo 'server-setup: commit these files first.' >&2; exit 1; }
git archive HEAD "${files[@]}" |
  ssh "$1" 'set -e; work=$(mktemp -d); trap "rm -rf $work" EXIT; tar -x -C "$work"; sudo bash "$work/deploy/install.sh"'
