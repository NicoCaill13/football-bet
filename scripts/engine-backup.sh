#!/usr/bin/env bash
# Dumps the local engine database to a directory outside the repository, read-only on the database.
#   ENGINE_BACKUP_DIR       required, destination of the dumps
#   ENGINE_BACKUP_COPY_DIR  optional, second destination on another disk; must already exist
#   ENGINE_BACKUP_KEEP      optional, number of valid dumps to keep in each directory, 1 or more.
#                           Without it, no dump is ever deleted
# Old dumps are deleted only once the new one is written, verified and copied. A dump whose
# checksum is missing or wrong is neither counted nor deleted: it is reported.
set -euo pipefail
umask 077

fail() { echo "engine-backup: $1" >&2; exit 1; }

repo=$(cd "$(dirname "$0")/.." && pwd -P)
keep=${ENGINE_BACKUP_KEEP:-}
case "$keep" in
  '') ;;
  *[!0-9]* | 0*) fail 'ENGINE_BACKUP_KEEP must be a whole number, 1 or more.' ;;
esac
container=${ENGINE_DB_CONTAINER:-football-bet-engine-db}
[ -n "${ENGINE_BACKUP_DIR:-}" ] || fail 'ENGINE_BACKUP_DIR is required.'

outside_repo() {
  case "$1/" in "$repo"/*) fail "$2 must be outside the repository." ;; esac
}

mkdir -p "$ENGINE_BACKUP_DIR"
dir=$(cd "$ENGINE_BACKUP_DIR" && pwd -P)
outside_repo "$dir" ENGINE_BACKUP_DIR
copy=''
if [ -n "${ENGINE_BACKUP_COPY_DIR:-}" ]; then
  # Not created here: an unplugged disk must fail instead of filling the local one.
  [ -d "$ENGINE_BACKUP_COPY_DIR" ] || fail 'ENGINE_BACKUP_COPY_DIR does not exist.'
  copy=$(cd "$ENGINE_BACKUP_COPY_DIR" && pwd -P)
  outside_repo "$copy" ENGINE_BACKUP_COPY_DIR
fi

name="engine-$(date -u +%Y%m%dT%H%M%SZ).dump"
[ ! -e "$dir/$name" ] || fail "$name already exists."
partial="$dir/.$name.partial"
trap 'rm -f "$partial"' EXIT

docker exec "$container" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$partial"
docker exec -i "$container" pg_restore --list < "$partial" > /dev/null
mv "$partial" "$dir/$name"
(cd "$dir" && shasum -a 256 "$name" > "$name.sha256")

if [ -n "$copy" ]; then
  cp "$dir/$name" "$dir/$name.sha256" "$copy/"
  (cd "$copy" && shasum -a 256 -c "$name.sha256" > /dev/null)
fi

# Names carry the UTC date: reverse name order is newest first.
prune() {
  local valid=0 file
  while IFS= read -r file; do
    if ! (cd "$1" && shasum -a 256 -c "$file.sha256" > /dev/null 2>&1); then
      echo "engine-backup: $1/$file has no valid checksum, kept." >&2
      continue
    fi
    valid=$((valid + 1))
    [ "$valid" -le "$keep" ] || rm -f "$1/$file" "$1/$file.sha256"
  done < <(cd "$1" && ls -1 | grep -E '^engine-[0-9]{8}T[0-9]{6}Z\.dump$' | sort -r)
}
if [ -n "$keep" ]; then
  prune "$dir"
  [ -z "$copy" ] || prune "$copy"
fi
echo "$dir/$name"
