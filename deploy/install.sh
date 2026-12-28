#!/usr/bin/env bash
# Server side of scripts/server-setup.sh: installs Docker, the user, the few files needed to run
# the image, and a .env with generated database passwords. Can be run again: an existing .env is
# kept. Starts no container and enables no timer.
set -euo pipefail

APP=/opt/football-bet
BACKUPS=/var/backups/football-bet
source=$(cd "$(dirname "$0")/.." && pwd -P)

[ "$(id -u)" -eq 0 ] || { echo 'install: must run as root.' >&2; exit 1; }
for unit in football-bet-engine.timer football-bet-engine.service; do
  case "$(systemctl is-active "$unit" || true)" in
    active | activating) echo "install: $unit is active, stop it first." >&2; exit 1 ;;
  esac
done

if ! docker compose version > /dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2 curl > /dev/null
fi
systemctl enable --now docker > /dev/null 2>&1

id engine > /dev/null 2>&1 || useradd --create-home --shell /bin/bash engine
usermod -aG docker engine
install -d -o engine -g engine -m 750 "$APP" "$APP/scripts"
install -d -o engine -g engine -m 700 "$BACKUPS"
install -o engine -g engine -m 644 "$source/deploy/compose.yml" "$APP/compose.yml"
install -o engine -g engine -m 755 "$source"/scripts/{daily,engine-backup,engine-verify-backup,notify-run}.sh "$APP/scripts/"
install -m 644 "$source"/deploy/systemd/football-bet-engine.{service,timer} /etc/systemd/system/
systemctl daemon-reload

if [ ! -e "$APP/.env" ]; then
  install -o engine -g engine -m 600 /dev/null "$APP/.env"
  cat > "$APP/.env" <<ENV
ENGINE_DB_PASSWORD=$(openssl rand -hex 24)
ENGINE_APP_PASSWORD=$(openssl rand -hex 24)
FOOTBALL_DATA_ORG_API_KEY=
ENGINE_HEALTHCHECK_URL=
ENGINE_BACKUP_DIR=$BACKUPS
ENGINE_BACKUP_KEEP=6
ENV
fi
for name in FOOTBALL_DATA_ORG_API_KEY ENGINE_HEALTHCHECK_URL; do
  grep -qE "^$name=.+" "$APP/.env" || echo "install: $name is still empty in $APP/.env"
done
echo "install: done, $(docker --version)"
