#!/bin/bash
# Mints a GitHub App installation token and writes it where gh reads it (ADR-0003).
#
# agency-gh.service runs the installed copy, /usr/local/lib/agency-app/mint.sh, which only
# root can change. Editing this file changes nothing until Manuel installs it again
# (docs/runbooks/github-app.md).
#
# Secrets: the private key, the JWT and the token never reach the output, the journal, a
# command line (any user can read those in /proc) or a temporary file outside the output
# folder. Errors from curl, openssl and jq are dropped, and answers from GitHub are never
# printed: only HTTP codes and checked values are.
#
# Exit codes: 0 done; 75 a network problem or a GitHub outage, which the service retries
# after 15 seconds; 1 anything else, which waits for the next run of the timer.
# On any failure the previous token stays in place until it expires.
set +xv # before anything else: a traced run would print the secrets
set -uo pipefail
umask 027
export LC_ALL=C PATH=/usr/bin:/bin

readonly OWNER=Lolo-MindRise
readonly REPO=agency
# Exactly what a token may do. GitHub adds nothing to it, and the answer is checked.
readonly PERMISSIONS='{"actions":"read","checks":"read","contents":"write","metadata":"read","pull_requests":"write"}'

say() { printf 'agency-gh: %s\n' "$1"; }
fail() {
  say "$1" >&2
  exit "${2:-1}"
}
readonly RETRY=75

# systemd sets the two folders; app.env holds the client ID, which is not a secret.
key="${CREDENTIALS_DIRECTORY:-}/app-key"
out="${RUNTIME_DIRECTORY:-}"
client_id="${CLIENT_ID:-}"
api="${AGENCY_GH_API:-https://api.github.com}"

[[ -n "${CREDENTIALS_DIRECTORY:-}" && -r "$key" ]] || fail 'the private key was not handed over by systemd'
[[ -n "$out" && -d "$out" && -w "$out" ]] || fail 'the output folder is missing or not writable'
[[ "$client_id" =~ ^[A-Za-z0-9._-]+$ ]] || fail 'CLIENT_ID is missing or malformed in /etc/agency-app/app.env'
# Plain HTTP is only for the tests, on this machine.
if [[ "$api" == https://* ]]; then
  proto='=https'
elif [[ "$api" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]; then
  proto='=http'
else
  fail 'AGENCY_GH_API must be an https address'
fi

b64url() { openssl base64 -A 2>/dev/null | tr '+/' '-_' | tr -d '='; }

# request METHOD PATH [BODY]: calls GitHub with $bearer. Sets $status and $answer.
# The credential goes to curl on standard input, never as an argument. Redirects are not
# followed, so it cannot be sent to another host.
request() {
  local method=$1 path=$2 reply rc
  local -a body=()
  [[ $# -lt 3 ]] || body=(--data "$3")
  reply=$(printf 'header = "Authorization: Bearer %s"\n' "$bearer" |
    curl -q --config - --silent --proto "$proto" --connect-timeout 10 --max-time 20 \
      --request "$method" --header 'Accept: application/vnd.github+json' \
      --user-agent agency-gh-mint --write-out '\n%{http_code}' \
      ${body[@]+"${body[@]}"} "$api$path" 2>/dev/null)
  rc=$?
  [[ $rc -eq 0 ]] || fail "cannot reach GitHub (curl exit $rc)" "$RETRY"
  status=${reply##*$'\n'}
  answer=${reply%$'\n'*}
}

# check WHAT EXPECTED HINT: stops unless the last request answered with the expected code.
check() {
  [[ "$status" != "$2" ]] || return 0
  [[ "$status" =~ ^[0-9]{3}$ ]] || fail "$1: GitHub's answer has no HTTP code" "$RETRY"
  if [[ "$status" == 429 || "$status" == 5* ]]; then
    fail "$1: GitHub answered HTTP $status" "$RETRY"
  fi
  fail "$1: GitHub answered HTTP $status ($3)"
}

# field FILTER: one value from the last answer, or nothing.
field() { printf '%s' "$answer" | jq -r "$1" 2>/dev/null; }

# 1. The time, from GitHub. A paused WSL can wake up with its clock behind, and GitHub
#    refuses a JWT from the past. /rate_limit does not count against any limit.
date_header=$(curl -q --silent --proto "$proto" --connect-timeout 10 --max-time 20 --output /dev/null \
  --user-agent agency-gh-mint --write-out '%header{date}' "$api/rate_limit" 2>/dev/null)
rc=$?
[[ $rc -eq 0 ]] || fail "cannot reach GitHub (curl exit $rc)" "$RETRY"
[[ "$date_header" =~ ^[A-Za-z]{3},\ [0-9]{2}\ [A-Za-z]{3}\ [0-9]{4}\ [0-9:]{8}\ GMT$ ]] ||
  fail 'GitHub sent no usable Date header' "$RETRY"
now=$(date -u -d "$date_header" +%s 2>/dev/null) || fail 'GitHub sent no usable Date header' "$RETRY"
drift=$((now - $(date -u +%s)))
if ((drift > 60 || drift < -60)); then
  say "this machine's clock is ${drift#-} seconds $([[ $drift -gt 0 ]] && echo behind || echo ahead of) GitHub's; using GitHub's time"
fi

# 2. The JWT: at most 10 minutes long, and dated a minute back, as GitHub's docs advise.
header=$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | b64url)
payload=$(printf '{"iat":%d,"exp":%d,"iss":"%s"}' "$((now - 60))" "$((now + 540))" "$client_id" | b64url)
signature=$(printf '%s.%s' "$header" "$payload" | openssl dgst -sha256 -sign "$key" -passin pass: 2>/dev/null | b64url) ||
  fail 'the private key cannot sign: it is not a valid, unencrypted RSA key'
[[ -n "$header" && -n "$payload" && -n "$signature" ]] || fail 'the JWT could not be built'
bearer="$header.$payload.$signature"

# 3. The App's installation on this repository, then a token for this repository only.
request GET "/repos/$OWNER/$REPO/installation"
check 'finding the installation' 200 '401: wrong client ID, or the key was revoked; 404: the App is not installed on the repository'
installation=$(field '.id | numbers')
[[ "$installation" =~ ^[0-9]+$ ]] || fail 'the installation answer has no id'

request POST "/app/installations/$installation/access_tokens" "{\"repositories\":[\"$REPO\"],\"permissions\":$PERMISSIONS}"
check 'creating the token' 201 '403: the installation is suspended; 422: the App lacks a permission that mint.sh asks for'
unset bearer signature

token=$(field '.token | strings')
expires=$(field '.expires_at | strings')
[[ "$token" =~ ^ghs_[A-Za-z0-9_.-]+$ ]] || fail 'the token answer has no usable token'
[[ "$expires" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z$ ]] || fail 'the token answer has no usable expiry time'
[[ "$(field "(.permissions == $PERMISSIONS) and ([.repositories[].name] == [\"$REPO\"])")" == true ]] ||
  fail 'the token does not have exactly the expected permissions and repository, so it is not used'
unset answer

# 4. Write each file aside and rename it into place: gh sees the old file or the new one,
#    never half of one. Leftovers of a killed run go first.
trap 'rm -f "$out"/.new.*' EXIT
rm -f "$out"/.new.*
put() {
  local tmp
  tmp=$(mktemp "$out/.new.XXXXXX" 2>/dev/null) && cat >"$tmp" 2>/dev/null && chmod 0640 "$tmp" 2>/dev/null &&
    mv -fT "$tmp" "$out/$1" 2>/dev/null
}
# version 1 stops gh from migrating the folder, which it cannot write to.
printf 'version: "1"\ngit_protocol: https\nprompt: disabled\n' | put config.yml || fail 'cannot write the gh config'
printf 'github.com:\n    git_protocol: https\n    user: x-access-token\n    oauth_token: "%s"\n    users:\n        x-access-token:\n            oauth_token: "%s"\n' "$token" "$token" |
  put hosts.yml || fail 'cannot write the token file'
unset token
say "new token for $OWNER/$REPO, valid until $expires"
