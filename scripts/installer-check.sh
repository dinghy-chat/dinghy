#!/usr/bin/env bash
# Runs install.sh as a new owner would, on a copy of the release's files.
# Usage: scripts/installer-check.sh <image>
set -euo pipefail
export DO_NOT_TRACK=1

image="${1:?Usage: installer-check.sh <image>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
port=$((36000 + $$ % 900))
export COMPOSE_PROJECT_NAME="dinghy-installer-$$" DINGHY_IMAGE="$image" DINGHY_PORT="$port"
cp "$root/compose.yaml" "$root/settings.example" "$work/"
# shellcheck source=scripts/links.sh
. "$root/scripts/links.sh"

proxy=""
cleanup() {
  if [ -n "$proxy" ]; then docker rm -f "$proxy" >/dev/null 2>&1 || true; fi
  (cd "$work" && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  rm -rf "$work"
}
trap cleanup EXIT
# Through a pipe, as the one-line install does, so a command that reads standard input would eat the script.
install_with() { (cd / && DINGHY_DIR="$work" setsid bash -s -- "$@" <"$root/install.sh"); }

# The script and the file that it installs name one release.
script_version="$(sed -n 's/^version="\(.*\)"$/\1/p' "$root/install.sh")"
grep -q "ghcr.io/dinghy-chat/dinghy:$script_version}" "$root/compose.yaml" && pass "install.sh and compose.yaml name one release ($script_version)" || fail "install.sh names $script_version, and compose.yaml names another"

# Refusals, which change nothing.
if install_with --local --domain chat.example.com >"$work/conflict.log" 2>&1; then
  fail "it accepted both --local and --domain"
else
  grep -q 'either --local or --domain' "$work/conflict.log" && pass "it refuses conflicting options" || fail "wrong error: $(tail -1 "$work/conflict.log")"
fi
if install_with --domain https://chat.example.com --email a@example.com --name A --workspace B --origin https://www.example.com >"$work/url.log" 2>&1; then
  fail "it accepted a URL as a domain"
else
  grep -q 'Give only the domain' "$work/url.log" && pass "a URL in place of a domain gets a clear error" || fail "wrong error: $(tail -1 "$work/url.log")"
fi
if install_with --domain no-such-name.invalid --email a@example.com --name A --workspace B --origin https://www.example.com >"$work/dns.log" 2>&1; then
  fail "it accepted a domain with no DNS record"
else
  grep -q 'no DNS record' "$work/dns.log" && pass "a domain with no DNS record gets a clear error" || fail "wrong error: $(tail -1 "$work/dns.log")"
fi
if install_with --local >"$work/no-terminal.log" 2>&1; then
  fail "it ran with no answers and no terminal"
else
  grep -q 'Pass --email' "$work/no-terminal.log" && pass "with no terminal, it names the missing flag" || fail "wrong error: $(tail -1 "$work/no-terminal.log")"
fi
if install_with --local --email not-an-email --name A --workspace B --origin https://www.example.com >"$work/email.log" 2>&1; then
  fail "it accepted a bad email"
else
  grep -q 'The email is not valid: not-an-email' "$work/email.log" && pass "a bad email gets a clear error before the download" || fail "wrong error: $(tail -1 "$work/email.log")"
fi
[ ! -e "$work/.env" ] && pass "a refusal writes no settings" || fail "a refusal wrote settings"

# An answer that the setup refuses, then the same run again with a good one.
if install_with --local --no-backup-cron --email owner@example..com --name Owner --workspace Acme --origin https://www.example.com >"$work/bad.log" 2>&1; then
  fail "it accepted an email that the setup refuses"
else
  grep -q 'Nothing was created' "$work/bad.log" && pass "an answer that the setup refuses stops it" || fail "wrong error: $(tail -1 "$work/bad.log")"
fi

if grep -q 'New installs share daily usage reports' "$work/bad.log"; then
  fail "the installer announced reporting despite DO_NOT_TRACK"
else
  pass "the installer skips the reporting prompt with DO_NOT_TRACK"
fi

output="$(DO_NOT_TRACK='' install_with --local --no-backup-cron --no-telemetry --email owner@example.com --name Owner --workspace Acme --origin www.example.com 2>&1)" || {
  printf '%s\n' "$output" | tail -30
  fail "the install failed"
  exit 1
}
grep -q '^Daily usage reports: off' <<<"$output" && pass "the installer confirms the opt-out" || fail "missing opt-out confirmation"
link="$(link_in <<<"$output")"
[ -n "$link" ] && pass "it prints a sign-in link" || fail "it printed no sign-in link"
grep -qi 'password' <<<"$output" && fail "it still mentions a password" || pass "it mentions no password"
grep -q 'data-key=' <<<"$output" && pass "it prints the tag for the site" || fail "it printed no tag"
grep -q 'The chat works on https://www.example.com\.' <<<"$output" && pass "a website with no scheme gets https" || fail "it did not say which address the chat works on"
key="$(grep -A1 '^Save this backup key' <<<"$output" | tail -1 | tr -d ' ')"
[ "${#key}" -ge 40 ] && [ "$(grep -c -- "$key" <<<"$output")" = 2 ] && pass "it prints the backup key at once and at the end" || fail "it did not print the backup key twice"
[ "$(grep -c '/link?for=' <<<"$output")" = 1 ] && pass "it prints 1 sign-in link" || fail "it prints more than 1 sign-in link"
grep -q 'Restart to turn on' <<<"$output" && fail "it tells the owner to do a restart that it already did" || pass "it does the restart itself"
grep -q "Dinghy is running at http://localhost:$port" <<<"$output" && pass "it says where Dinghy runs" || fail "it did not say where Dinghy runs"
[ "$(stat -c %a "$work/.env")" = 600 ] && pass "the settings are private" || fail "the settings have mode $(stat -c %a "$work/.env")"
alerts="$(cd "$work" && docker compose exec -T app sh -c 'ls /secrets' | grep -c vapid || true)"
[ "$alerts" -ge 1 ] && pass "web push keys exist" || fail "no web push keys"
code="$(press_link "$link")"
[ "$code" = ok ] && pass "the owner signs in with that link" || fail "sign-in answered $code"

# A second run, with no answers and no terminal, changes nothing. The port now comes from the settings.
sed -i "s/^DINGHY_PORT=.*/DINGHY_PORT=$port/" "$work/.env"
unset DINGHY_PORT
second="$(install_with --no-backup-cron 2>&1)" && pass "a second run succeeds with no answers" || fail "a second run failed: $(tail -1 <<<"$second")"
grep -q "Dinghy is running at http://localhost:$port" <<<"$second" && pass "a second run reads the port from the settings" || fail "a second run did not find the port"
grep -qi 'backup key' <<<"$second" && fail "a second run made a new owner" || pass "a second run makes no new owner"
code="$(press_link "$(cd "$work" && docker compose exec -T app chat sign-in-link owner@example.com | link_in)")"
[ "$code" = ok ] && pass "chat sign-in-link still signs the owner in" || fail "sign-in answered $code after a second run"

if install_with --domain other.example.com >"$work/domain.log" 2>&1; then
  fail "a second run accepted another domain"
else
  grep -q 'already has settings' "$work/domain.log" && pass "a second run refuses to change the domain" || fail "wrong error: $(tail -1 "$work/domain.log")"
fi

# The proxy redirects the first request. The installer must wait for a 200 on /readyz.
proxy="$(docker run -d --rm -p 127.0.0.1::3000 --entrypoint node "$image" -e '
  let first = true;
  require("http").createServer((req, res) => {
    console.log(req.url);
    if (first) res.writeHead(302, { location: "/" });
    first = false;
    res.end();
  }).listen(3000)')"
public="http://$(docker port "$proxy" 3000/tcp)"
sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL='$public/'|" "$work/.env"
proxied="$(CHAT_DOMAIN=chat.invalid install_with --no-backup-cron 2>&1)" || fail "the proxy check failed"
grep -Fxq "Dinghy is running at $public" <<<"$proxied" && pass "PUBLIC_URL takes priority over the domain" || fail "it ignored PUBLIC_URL"
[ "$(docker logs "$proxy")" = $'/readyz\n/readyz' ] && pass "it waits for a successful readiness check" || fail "it did not retry /readyz after a redirect"

finish_checks
