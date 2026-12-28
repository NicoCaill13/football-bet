#!/usr/bin/env bash
# Tells Healthchecks.io how the engine run ended. Called by systemd after every run, failed or
# timed out included (ExecStopPost, see docs/hosting.md). Sends the outcome only: no log, no data.
#   ENGINE_HEALTHCHECK_URL  ping address of the check. Secret: never printed, nor passed to curl as
#                           an argument, where other users could read it
#   SERVICE_RESULT          set by systemd, "success" or the kind of failure
# A run without a signal raises the alert by itself, so a failed ping is only reported here.
set -euo pipefail

url=${ENGINE_HEALTHCHECK_URL:-}
result=${SERVICE_RESULT:-unknown}
case "$url" in
  '')
    echo 'notify-run: no alert, ENGINE_HEALTHCHECK_URL is not set.' >&2
    exit 0
    ;;
  https://*) ;;
  *)
    echo 'notify-run: ENGINE_HEALTHCHECK_URL must start with https://.' >&2
    exit 1
    ;;
esac
[ "$result" = success ] || url="${url%/}/fail"

if ! printf 'url = "%s"\n' "$url" |
  curl --silent --fail --output /dev/null --max-time 10 --retry 3 --retry-all-errors \
    --retry-max-time 45 --config - 2> /dev/null; then
  echo "notify-run: signal not sent (run result: $result)." >&2
  exit 1
fi
echo "notify-run: signal sent (run result: $result)."
