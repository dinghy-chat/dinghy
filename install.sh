#!/usr/bin/env bash
# Installs Dinghy on one server, and is safe to run again. See docs/self-hosting.md.
#
#   sudo ./install.sh
#
# It asks for what it needs. To run it with no questions, pass all of these:
#   --domain chat.example.com   Or --local, to try it on this machine with no domain.
#   --email you@example.com     The owner's login.
#   --name "Your Name"
#   --workspace "Your Company"
#   --origin https://example.com   The website that gets the chat.
# Other options:
#   --no-telemetry              Start with daily usage reports turned off.
#   --no-backup-cron            Do not add the nightly backup.
#   --yes                       Continue when the domain does not point at this server.
set -euo pipefail

# In a function, so that bash has read the whole file before any command runs. From a pipe, a command
# that reads standard input would otherwise take the rest of this script.
main() {
version="0.108.0"
repository="https://github.com/dinghy-chat/dinghy.git"
default_directory="${DINGHY_DIR:-/opt/dinghy}"

domain="" local_only=0 email="" name="" workspace="" origin="" backup_cron=1 assume_yes=0
telemetry=""
while [ "$#" -gt 0 ]; do
  case "$1" in
  --domain | --email | --name | --workspace | --origin)
    [ "$#" -ge 2 ] || {
      echo "$1 needs a value." >&2
      exit 2
    }
    case "$1" in
    --domain) domain="$2" ;;
    --email) email="$2" ;;
    --name) name="$2" ;;
    --workspace) workspace="$2" ;;
    --origin) origin="$2" ;;
    esac
    shift 2
    ;;
  --local)
    local_only=1
    shift
    ;;
  --no-telemetry)
    telemetry=off
    shift
    ;;
  --no-backup-cron)
    backup_cron=0
    shift
    ;;
  --yes)
    assume_yes=1
    shift
    ;;
  --help | -h)
    echo "Read the top of this script for the options:"
    echo "https://github.com/dinghy-chat/dinghy/blob/v$version/install.sh"
    [ ! -f "${BASH_SOURCE[0]:-}" ] || sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  *)
    echo "Unknown option: $1. Read the top of this script for the options." >&2
    exit 2
    ;;
  esac
done

say() { printf '\n==> %s\n' "$1"; }
warn() { printf '\nWarning: %s\n' "$1" >&2; }
stop() {
  printf '\nStopped: %s\n' "$1" >&2
  exit 1
}
has_terminal() { (: </dev/tty) 2>/dev/null; }
# ask <variable> <question>: keeps a value that a flag already set.
ask() {
  [ -z "${!1}" ] || return 0
  has_terminal || stop "This has no terminal to ask at. Pass --${1}."
  local answer=""
  while [ -z "$answer" ]; do
    printf '%s ' "$2" >/dev/tty
    read -r answer </dev/tty
  done
  printf -v "$1" '%s' "$answer"
}
ask_owner() {
  ask email "The email for your owner login:"
  # Here too, because the setup checks it only after the download.
  while [[ ! "$email" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; do
    has_terminal || stop "The email is not valid: $email"
    printf 'That email is not valid: %s\n' "$email" >/dev/tty
    email=""
    ask email "The email for your owner login:"
  done
  ask name "Your name:"
  ask workspace "Your company or project:"
  ask origin "The website that gets the chat, such as https://example.com:"
}

if [ "$local_only" = 1 ] && [ -n "$domain" ]; then
  stop "Choose either --local or --domain."
fi
if [ "$(uname -s)" != "Linux" ]; then
  stop "This installer is for a Linux server. On another system, follow docs/self-hosting.md."
fi

# ---- Docker.
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  [ "$(id -u)" = 0 ] || stop "Docker is missing, and installing it needs root. Run this with sudo."
  say "Installing Docker"
  installed=0
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    if apt-get install -y -qq docker.io docker-compose-v2 >/dev/null 2>&1; then installed=1; fi
  fi
  if [ "$installed" = 0 ]; then
    command -v curl >/dev/null 2>&1 || stop "Install curl or Docker, and run this again."
    curl -fsSL https://get.docker.com | sh
  fi
  command -v systemctl >/dev/null 2>&1 && systemctl enable --now docker >/dev/null 2>&1 || true
fi
docker info >/dev/null 2>&1 || stop "Docker is installed, but this user cannot use it. Run this with sudo."
if ! command -v curl >/dev/null 2>&1; then
  command -v apt-get >/dev/null 2>&1 || stop "Install curl, and run this again."
  apt-get install -y -qq curl >/dev/null
fi

# ---- The files. From a checkout, it stays there. From a pipe, it gets this release.
script_directory=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
if [ -n "$script_directory" ] && [ -f "$script_directory/compose.yaml" ]; then
  directory="$script_directory"
else
  directory="$default_directory"
  if [ ! -f "$directory/compose.yaml" ]; then
    [ "$(id -u)" = 0 ] || stop "Getting the files into $directory needs root. Run this with sudo."
    command -v git >/dev/null 2>&1 || {
      command -v apt-get >/dev/null 2>&1 || stop "Install git, and run this again."
      apt-get install -y -qq git >/dev/null
    }
    say "Getting Dinghy $version"
    git clone -q --depth 1 -b "v$version" "$repository" "$directory"
    # Git refuses to upgrade a folder that belongs to another user.
    if [ -n "${SUDO_USER:-}" ]; then chown -R "$SUDO_USER" "$directory"; fi
  fi
fi
cd "$directory"

# ---- The questions, and the settings. A second run keeps the settings it finds.
fresh=0
if [ -f .env ] && [ -n "$domain" ] && [ "$domain" != "$(sed -n 's/^CHAT_DOMAIN=//p' .env | tail -1)" ]; then
  stop "This install already has settings, so --domain would do nothing. To change the domain, read docs/troubleshooting.md."
fi
if [ ! -f .env ]; then
  fresh=1
  if [ "$local_only" = 0 ] && [ -z "$domain" ]; then
    has_terminal || stop "This has no terminal to ask at. Pass --domain or --local."
    printf 'Your domain, such as chat.example.com. Leave it empty to try Dinghy on this machine: ' >/dev/tty
    IFS= read -r domain </dev/tty
  fi
fi

if [ "$fresh" = 1 ] && [ -n "$domain" ]; then
  case "$domain" in
  */* | *" "*) stop "Give only the domain, such as chat.example.com." ;;
  esac
  addresses="$(getent ahostsv4 "$domain" 2>/dev/null | awk '{print $1}' | sort -u || true)"
  [ -n "$addresses" ] || [ "$assume_yes" = 1 ] ||
    stop "$domain has no DNS record yet. Add an A record that points at this server, and run this again."
  ours=0
  for address in $addresses; do
    if hostname -I 2>/dev/null | tr ' ' '\n' | grep -qx "$address"; then ours=1; fi
  done
  if [ "$ours" = 0 ] && [ "$assume_yes" = 0 ]; then
    printf '\n%s points at %s, which is not an address on this server.\n' "$domain" "$addresses"
    echo "That is fine behind NAT. With another address, or a proxy, the certificate can fail."
    has_terminal || stop "Fix the record, or pass --yes."
    printf 'Continue? [y/N] ' >/dev/tty
    IFS= read -r answer </dev/tty
    case "$answer" in
    y | Y | yes) ;;
    *) stop "Fix the record, and run this again." ;;
    esac
  fi
  for port in 80 443; do
    if command -v ss >/dev/null 2>&1 && ss -ltnH "sport = :$port" 2>/dev/null | grep -q .; then
      stop "Another program uses port $port on this server. Stop it, or follow docs/self-hosting.md for another proxy."
    fi
  done
fi

interactive=0
if [ -z "$email" ] || [ -z "$name" ] || [ -z "$workspace" ] || [ -z "$origin" ]; then interactive=1; fi
if [ "$fresh" = 1 ]; then
  ask_owner
  cp settings.example .env
  chmod 600 .env
  if [ -n "$domain" ]; then
    sed -i "s|^CHAT_DOMAIN=.*|CHAT_DOMAIN=$domain|; s|^# COMPOSE_PROFILES=tls|COMPOSE_PROFILES=tls|" .env
  fi
fi
# With sudo, the person who ran it still needs to read this.
if [ -n "${SUDO_USER:-}" ]; then chown "$SUDO_USER" .env; fi

# ---- Start it.
say "Starting Dinghy. The first start downloads a few hundred MB."
if ! docker compose up -d --wait; then
  docker compose ps -a >&2 || true
  echo >&2
  stop "It did not start. Read the output above, and docker compose logs. Then run this again."
fi

# ---- The owner. A failed setup, such as a bad email, changes nothing, and a second run asks again.
created=0
operators="$(docker compose exec -T postgres psql -U postgres -d dinghy -tAc 'select count(*) from operator')"
if [ "$operators" = 0 ]; then
  # Read the effective settings inside Compose, including .env and any shell overrides.
  if [ -z "$telemetry" ] && ! docker compose exec -T app node --input-type=module -e '
    import { loadConfig, telemetryLocked } from "./apps/server/src/config.ts";
    process.exit(telemetryLocked(loadConfig(process.env)) ? 1 : 0);
  '; then
    telemetry=off
  fi
  if [ -z "$telemetry" ]; then
    telemetry=on
    echo "New installs share daily usage reports unless disabled. They include a random installation ID, version, usage ranges and features. No chat content."
    echo "See https://dinghy.chat/docs/self-hosting#usage-reports or pass --no-telemetry to skip it."
    if [ "$interactive" = 1 ] && has_terminal; then
      printf 'Share daily usage reports? [Y/n] ' >/dev/tty
      IFS= read -r answer </dev/tty
      case "$answer" in "" | y | Y | yes | Yes | YES) ;; *) telemetry=off ;; esac
    fi
  fi
  ask_owner
  say "Creating your account"
  if output="$(docker compose exec -T app chat setup --telemetry "$telemetry" --email "$email" --name "$name" --workspace "$workspace" --origin "$origin")"; then
    created=1
    grep '^Daily usage reports:' <<<"$output" || true
    backup_key="$(sed -n 's/^Backup private key, shown only now: //p' <<<"$output")"
    # Printed at once too, because nothing can show it again if a later step stops.
    [ -z "$backup_key" ] || echo "Your backup key, which the end of this install repeats: $backup_key"
  else
    [ -z "$output" ] || printf '%s\n' "$output"
    stop "The setup failed, with the error above. Run this again to answer again."
  fi
  # The restart turns on web push, with the keys that the setup made.
  say "Turning on web push"
  docker compose restart app >/dev/null ||
    stop "The restart failed, so web push stays off. Run: docker compose restart app"
  docker compose up -d --wait >/dev/null ||
    stop "The app did not come back after the restart. Read: docker compose logs app"
fi

# ---- The nightly backup. Its output and any failure go to the system log, tagged dinghy-backup.
backup_skipped=""
if [ "$backup_cron" = 1 ] && [ ! -f /etc/cron.d/dinghy ]; then
  if [ "$(id -u)" != 0 ]; then
    backup_skipped="the installer did not run as root"
  elif [ ! -d /etc/cron.d ] || ! { pgrep -x cron || pgrep -x crond; } >/dev/null 2>&1; then
    backup_skipped="this server runs no cron"
  elif ! command -v logger >/dev/null 2>&1; then
    backup_skipped="this server has no logger command for the backup's output"
  else
    printf '%s\n' \
      '# Added by the Dinghy installer. A backup on this disk does not survive the loss of this disk.' \
      '# Read its output with: journalctl -t dinghy-backup (or grep dinghy-backup /var/log/syslog)' \
      "17 3 * * * root cd $(printf '%q' "$directory") && { docker compose run --rm -T migrate chat backup || logger -p user.err -t dinghy-backup 'The nightly Dinghy backup FAILED. Read the lines above.'; } 2>&1 | logger -t dinghy-backup" \
      >/etc/cron.d/dinghy
  fi
fi
[ -z "$backup_skipped" ] || warn "No nightly backup was added, because $backup_skipped. Read docs/self-hosting.md to add one."

# ---- Check it from outside the containers.
# Read the app's settings after Compose has applied environment overrides and parsed .env.
address="$(docker compose exec -T app sh -c '
  if [ -n "$PUBLIC_URL" ]; then
    printf "%s" "${PUBLIC_URL%/}"
  elif [ -n "$CHAT_DOMAIN" ]; then
    printf "https://%s" "$CHAT_DOMAIN"
  else
    printf "http://localhost:%s" "${DINGHY_PORT:-3000}"
  fi
')"
say "Checking $address"
ready=0
for _ in $(seq 1 30); do
  if status="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$address/readyz")" && [ "$status" = 200 ]; then
    ready=1
    break
  fi
  sleep 2
done

echo
if [ "$ready" = 1 ]; then
  echo "Dinghy is running at $address"
else
  echo "Dinghy started, but $address/readyz does not answer yet."
  if [[ "$address" == https://* ]]; then
    echo "Check the domain's DNS record and the firewall settings."
    echo "If you use the included Caddy proxy, check ports 80 and 443 and run: cd $directory && docker compose logs caddy"
  fi
fi
if [ "$created" = 1 ]; then
  if [ -n "$backup_key" ]; then
    printf '\nSave this backup key away from this server. Nothing shows it again.\n  %s\n' "$backup_key"
  fi
  # A new link, because the one from the setup may expire while this runs. Each works once.
  link="$(docker compose exec -T app chat sign-in-link "$email" | grep '^http' || true)"
  [ -z "$link" ] || printf '\nSign in with this link. It works once, for 15 minutes.\n  %s\n' "$link"
  printf '\nFor a new link, run:\n  cd %s && %sdocker compose exec app chat sign-in-link %s\n' "$directory" "${SUDO_USER:+sudo }" "$email"
  printf '\nPut this tag on your site, before the closing body tag.\n  %s\n  %s\n' \
    "$(grep '^<script' <<<"$output")" "$(grep '^The chat works on' <<<"$output")"
fi
echo
echo "The files are in $directory. Run docker compose commands there${SUDO_USER:+, with sudo in front}."
if [ -f /etc/cron.d/dinghy ] && { pgrep -x cron >/dev/null 2>&1 || pgrep -x crond >/dev/null 2>&1; }; then
  echo "A backup runs every night, on this disk. To keep a copy elsewhere: https://dinghy.chat/docs/self-hosting#backups"
else
  echo "Nothing takes backups on a schedule. To add one: https://dinghy.chat/docs/self-hosting#backups"
fi
[ "$created" = 0 ] || echo "Email is off. To turn it on: https://dinghy.chat/docs/self-hosting#settings"
echo "Your next steps: https://dinghy.chat/docs/"
[ "$ready" = 1 ]
}

main "$@"
