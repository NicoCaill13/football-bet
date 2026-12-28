#!/usr/bin/env bash
# Fills the two outside secrets of the server .env, without ever displaying them: the
# football-data.org key, read from the local .env, and the Healthchecks.io address, typed here
# (Enter keeps the one already there). Sent through stdin, never as an argument.
# Usage: server-secrets.sh <ssh host>
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "server-secrets: $1" >&2; exit 1; }
[ $# -eq 1 ] || fail 'usage: server-secrets.sh <ssh host>'
key=$(sed -n 's/^FOOTBALL_DATA_ORG_API_KEY=//p' .env | tail -1 | tr -d "\"' \r")
[ -n "$key" ] || fail 'FOOTBALL_DATA_ORG_API_KEY is missing in the local .env.'
read -rsp 'Healthchecks.io address (hidden, Enter to keep): ' url
echo
case "$url" in '' | https://*) ;; *) fail 'the address must start with https://.' ;; esac

{
  echo "FOOTBALL_DATA_ORG_API_KEY=$key"
  [ -z "$url" ] || echo "ENGINE_HEALTHCHECK_URL=$url"
} | ssh "$1" 'sudo bash -c '\''
  set -euo pipefail
  file=/opt/football-bet/.env
  [ -f "$file" ] || { echo "run server-setup.sh first" >&2; exit 1; }
  while IFS= read -r line; do
    kept=$(grep -v "^${line%%=*}=" "$file")
    printf "%s\n%s\n" "$kept" "$line" > "$file"
    echo "server-secrets: ${line%%=*} set"
  done'\'
