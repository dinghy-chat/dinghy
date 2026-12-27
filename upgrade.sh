#!/usr/bin/env bash
# Moves this install to a newer release, and says how to go back. See docs/self-hosting.md.
#
#   sudo ./upgrade.sh            To the latest release.
#   sudo ./upgrade.sh v1.2.3     To this release.
#
# --yes answers yes when a release needs something from you.
set -euo pipefail

# In a function, so that bash has read the whole file before Git replaces it with the new release's.
main() {
stop() {
  printf '\nStopped: %s\n' "$1" >&2
  exit 1
}
say() { printf '\n==> %s\n' "$1"; }

target="" assume_yes=0
while [ "$#" -gt 0 ]; do
  case "$1" in
  --yes) assume_yes=1 ;;
  --help | -h)
    sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    target="${1#v}"
    [[ "$target" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "$1 is not a release, such as v1.2.3."
    ;;
  esac
  shift
done

directory="$(cd "$(dirname "$0")" && pwd)"
cd "$directory"
[ -d .git ] || stop "This folder is not a Git clone, so it cannot upgrade itself. Read docs/self-hosting.md."
[ -w .git ] || stop "This user cannot change $directory. Run this with sudo."
docker info >/dev/null 2>&1 || stop "This user cannot use Docker. Run this with sudo."
# With sudo, the folder can belong to the person who ran it, and Git refuses that without this setting.
git() { command git -c safe.directory="$directory" "$@"; }

version_in() { sed -n 's|.*dinghy-chat/dinghy:\([0-9.]*\)}.*|\1|p'; }
postgres_in() { sed -n 's|.*/var/lib/postgresql/\([0-9]*\)/docker.*|\1|p'; }
newest_of() { printf '%s\n' "$@" | sort -V | tail -1; }

current="$(version_in <compose.yaml)"
if [ -z "$target" ]; then
  tags="$(git ls-remote --tags --refs origin)" || stop "Could not read the list of releases. Nothing changed."
  target="$(sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' <<<"$tags" | sort -V | tail -1)"
fi
if [ "$target" = "$current" ]; then
  # Also finishes an upgrade that stopped before the app started.
  docker compose up -d --wait
  printf '\nDinghy runs %s, and there is nothing to upgrade.\n' "$current"
  exit 0
fi
[ "$(newest_of "$current" "$target")" = "$target" ] ||
  stop "$target is older than $current, which this server runs. Read \"Going back\" in docs/self-hosting.md."

changed="$(git diff --name-only HEAD)"
[ -z "$changed" ] || stop "You changed files that belong to the release:
$changed
Move a change to compose.yaml into compose.override.yaml, which upgrades leave alone. Then put each file
back with git restore <file>, and run this again."

say "Getting Dinghy $target. This server runs $current"
git fetch -q --no-tags origin "refs/tags/v$target:refs/tags/v$target" || stop "Could not get release $target. Nothing changed."

old_postgres="$(postgres_in <compose.yaml)"
new_postgres="$(git show "v$target:compose.yaml" | postgres_in)"
[ "$old_postgres" = "$new_postgres" ] ||
  stop "$target moves Postgres from $old_postgres to $new_postgres. Nothing changed. Read \"Upgrading Postgres\" in docs/self-hosting.md."

notes="$(git show "v$target:CHANGELOG.md" | awk -v current="$current" '
  /^## \[/ {
    version = substr($2, 2, length($2) - 2)
    if (version == current) exit
    wanted = 0
  }
  /^### / { wanted = ($0 == "### Upgrading"); next }
  wanted && /^[^#]/ { if (!seen[version]++) print version; print }')"
if [ -n "$notes" ]; then
  printf '\nBefore you upgrade, read what these releases need from you:\n\n%s\n' "$notes"
  if [ "$assume_yes" = 0 ]; then
    (: </dev/tty) 2>/dev/null || stop "Nothing changed. Pass --yes to continue."
    printf '\nContinue? [y/N] ' >/dev/tty
    read -r answer </dev/tty
    case "$answer" in
    y | Y | yes) ;;
    *) stop "Nothing changed." ;;
    esac
  fi
fi

# Before anything stops. A tag exists for some minutes before its image does.
docker pull "ghcr.io/dinghy-chat/dinghy:$target" ||
  stop "Could not download $target. Nothing changed. If it came out in the last hour, try again later."

started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
git switch -q --detach "v$target"
# What Git wrote as root goes back to the folder's owner, who can then use Git here without sudo.
if [ "$(id -u)" = 0 ]; then chown -R --from=root "$(stat -c %U:%G .)" .; fi

say "Starting $target"
upgraded=1
docker compose up -d --wait || upgraded=0

echo
if [ "$upgraded" = 1 ]; then
  echo "Dinghy runs $target. It ran $current before."
else
  docker compose logs --tail 20 migrate app >&2 || true
  printf '\n%s did not start. Read the output above.\n' "$target" >&2
fi
# Set only when a migration changed the data. The older release then needs this backup.
backup="$(docker compose logs --no-log-prefix --since "$started" migrate 2>/dev/null |
  sed -n 's/^Backed up to \(.*\) before migrating.*/\1/p' | tail -1)"
prefix="${SUDO_USER:+sudo }"
echo "To go back to $current, run these in $directory:"
[ -z "$backup" ] || echo "  ${prefix}docker compose stop app"
echo "  ${prefix}git switch --detach v$current"
[ -z "$backup" ] || echo "  ${prefix}docker compose run --rm migrate chat restore $backup"
echo "  ${prefix}docker compose up -d --wait"
[ -z "$backup" ] || echo "Going back loses the messages and settings that changed since the upgrade."
[ "$upgraded" = 1 ]
}

main "$@"; exit
