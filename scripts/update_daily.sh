#!/usr/bin/env bash
# Legacy API (API-Football) daily import. Not part of the V1.0 engine, never to be scheduled.
# Stops at the first HTTP error. Requires jq and the legacy API running on BASE.
set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
INJ_DAYS="${INJ_DAYS:-14}"

# === Détermine la saison Europe (août -> juillet) ===
Y=$(date +%Y)
M=$(date +%-m)
if [ "$M" -ge 8 ]; then SEASON=$Y; else SEASON=$((Y-1)); fi

LEAGUES=("L1" "PL" "SA" "LL" "BUN")
EURO=("UCL" "UEL" "UECL")

post() { curl --fail --silent --show-error -X POST "$BASE$1" | jq .; }

echo "== Daily update @ $(date) | season=$SEASON =="

for C in "${LEAGUES[@]}" "${EURO[@]}"; do
  echo "-- Fixtures $C --"
  post "/import/matches/$C/$SEASON"
  sleep 0.3
done

for C in "${LEAGUES[@]}" "${EURO[@]}"; do
  echo "-- Odds upcoming $C --"
  post "/odds/import/upcoming?league=$C&season=$SEASON&next=40"
  sleep 0.5
done

for L in "${LEAGUES[@]}"; do
  echo "-- Injuries sync $L (last ${INJ_DAYS}d) --"
  post "/import/injuries/sync?league=$L&season=$SEASON&days=$INJ_DAYS"
  sleep 0.4
done

for L in "${LEAGUES[@]}"; do
  echo "-- Player Impact build $L --"
  post "/import/players-impact/build?league=$L&season=$SEASON"
  sleep 0.5
done

echo "-- Sanity upcoming L1 (avec prédictions & best odds) --"
curl --fail --silent --show-error "$BASE/matches?league=L1&scope=upcoming&with=prediction&odds=best" | jq 'length, .[0]'
