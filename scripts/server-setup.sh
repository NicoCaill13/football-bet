#!/usr/bin/env bash
# Prepares an Ubuntu server for the engine: Docker, Node, user, clone on a fixed commit,
# dependencies. Writes no secret, starts no database, schedules nothing. Can be run again, also to
# move to another commit. From the development machine:
#   ssh <server> 'sudo bash -s -- <full commit hash>' < scripts/server-setup.sh
set -euo pipefail

REPOSITORY=https://github.com/NicoCaill13/football-bet.git
APP=/opt/football-bet
BACKUPS=/var/backups/football-bet
ENGINE_USER=engine

fail() { echo "server-setup: $1" >&2; exit 1; }
step() { echo "server-setup: $1"; }
as_engine() { (cd "$APP" && sudo -u "$ENGINE_USER" -H "$@"); }

install_docker() {
  step 'Docker'
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  NEEDRESTART_SUSPEND=1 apt-get install -y -qq docker.io docker-compose-v2 git curl xz-utils > /dev/null
  systemctl enable --now docker > /dev/null 2>&1
}

# Official build, checked against the published SHA-256, with the major version of .nvmrc.
install_node() {
  local major=$1 arch base work file
  if command -v node > /dev/null && [[ "$(node --version)" == "v$major."* ]]; then
    step "Node $(node --version) already installed"
    return
  fi
  step "Node $major"
  case "$(uname -m)" in
    aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) fail "unsupported machine $(uname -m)." ;;
  esac
  base="https://nodejs.org/dist/latest-v$major.x"
  work=$(mktemp -d)
  curl -fsSL --retry 3 -o "$work/SHASUMS256.txt" "$base/SHASUMS256.txt"
  file=$(awk '{print $2}' "$work/SHASUMS256.txt" | grep -E "^node-v$major\.[0-9.]+-linux-$arch\.tar\.xz$") ||
    fail "no Node $major build for $arch."
  curl -fsSL --retry 3 -o "$work/$file" "$base/$file"
  (cd "$work" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || fail 'Node checksum mismatch.'
  tar -xJf "$work/$file" -C /opt --no-same-owner
  for name in node npm npx; do
    ln -sfn "/opt/${file%.tar.xz}/bin/$name" "/usr/local/bin/$name"
  done
  rm -rf "$work"
}

main() {
  local commit=${1:-}
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || fail 'usage: server-setup.sh <full commit hash>'
  [ "$(id -u)" -eq 0 ] || fail 'must run as root.'
  # Never change the code under a run, or just before one.
  for unit in football-bet-engine.timer football-bet-engine.service; do
    case "$(systemctl is-active "$unit" || true)" in
      active | activating) fail "$unit is active: stop it first." ;;
    esac
  done

  install_docker

  step "user $ENGINE_USER"
  id "$ENGINE_USER" > /dev/null 2>&1 || useradd --create-home --shell /bin/bash "$ENGINE_USER"
  usermod -aG docker "$ENGINE_USER"
  install -d -o "$ENGINE_USER" -g "$ENGINE_USER" "$APP"
  install -d -o "$ENGINE_USER" -g "$ENGINE_USER" -m 700 "$BACKUPS"

  step "code at $commit"
  [ -d "$APP/.git" ] || as_engine git clone --quiet --no-checkout "$REPOSITORY" .
  as_engine git fetch --quiet origin
  # An empty index means a clone not checked out yet: nothing to lose.
  if [ -n "$(as_engine git ls-files)" ] && [ -n "$(as_engine git status --porcelain)" ]; then
    fail "$APP has local changes, nothing touched."
  fi
  as_engine git checkout --quiet --detach "$commit"

  install_node "$(tr -d 'v[:space:]' < "$APP/.nvmrc")"

  step 'dependencies'
  as_engine npm ci --no-audit --no-fund --loglevel=error
  as_engine npm run --silent engine:prisma:generate > /dev/null
  [ -z "$(as_engine git status --porcelain)" ] || fail 'the working tree is not clean after installation.'

  step "done: $(docker --version), Compose $(docker compose version --short), Node $(node --version)"
}

# Read in full before running: commands must not consume the script when it comes from stdin.
main "$@" < /dev/null
