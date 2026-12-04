#!/usr/bin/env bash
#
# Brings the DSO map on ACCEPTANCE (acc.dso.open-regels.nl) up to date: starts a
# run of the batch there and follows it to its end. Acceptance has no nightly run.
#
#   bash scripts/dso-map-run-acc.sh                  all gemeenten, about 13 minutes
#   bash scripts/dso-map-run-acc.sh gm0995 gm0361    only these
#
# It asks for the secret of the Keycloak client lde-batch on acceptance, or takes
# it from DSO_MAP_CLIENT_SECRET.
#
# Only acceptance: there is no way to give it another address, and it refuses to
# run when the ones below are changed to another environment. Production has its
# nightly run, and .github/workflows/dso-map-nightly.yml to start one by hand.
#
# The data come from DSO PRODUCTION, so a run counts towards what DSO allows us.
# Do not start one while production's run is going.
set -euo pipefail

MAP=https://acc.dso.open-regels.nl
API=https://acc.backend.linkeddata.open-regels.nl/v1/dso/map
TOKEN_URL=https://acc.keycloak.open-regels.nl/realms/ronl/protocol/openid-connect/token

for url in "$MAP" "$API" "$TOKEN_URL"; do
  if [[ "$url" != https://acc.* ]]; then
    echo "Refused: $url is not acceptance. This script never runs against production." >&2
    exit 2
  fi
done
for code in "$@"; do
  if [[ ! "$code" =~ ^gm[0-9]{4}$ ]]; then
    echo "Not a gemeente code: $code. Give codes like gm0995, or nothing for all." >&2
    exit 2
  fi
done
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

# jq on Windows ends its lines CRLF.
jqr() { jq -r "$@" | tr -d '\r'; }

if [ -z "${DSO_MAP_CLIENT_SECRET:-}" ]; then
  read -rsp "Secret of client lde-batch on acceptance: " DSO_MAP_CLIENT_SECRET
  echo
fi

# call METHOD URL [BODY] -> $status and $answer. Status 000 when nothing answered.
# Signs in every time: a token lives for minutes. Secrets go to curl on stdin,
# never as an argument.
call() {
  local token reply
  status=000
  answer=''
  token=$(printf %s "$DSO_MAP_CLIENT_SECRET" | curl -sS -m 30 "$TOKEN_URL" \
    -d grant_type=client_credentials -d client_id=lde-batch \
    --data-urlencode client_secret@- | jqr '.access_token // empty') || true
  if [ -z "$token" ]; then
    answer='Keycloak gave no token: is this the secret of acceptance?'
    return
  fi
  reply=$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl -sS -m 60 -K - -w '\n%{http_code}' -X "$1" "$2" \
      ${3:+-H 'Content-Type: application/json' -d "$3"}) || true
  status=${reply##*$'\n'}
  answer=${reply%$'\n'*}
}

body=$(jq -cn '{trigger: "manual"}
  + (if $ARGS.positional == [] then {} else {authorities: $ARGS.positional} end)' --args "$@")

call POST "$API/runs" "$body"
if [ "$status" != 202 ]; then
  echo "The run was not started (HTTP $status): $answer" >&2
  exit 1
fi
run_id=$(jqr .data.runId <<<"$answer")
echo "Run $run_id started on acceptance. Ctrl+C stops watching, not the run."

unanswered=0
while true; do
  sleep 20
  call GET "$API/runs/$run_id"
  if [ "$status" != 200 ]; then
    unanswered=$((unanswered + 1))
    echo "HTTP $status, $unanswered in a row"
    if [ "$unanswered" -ge 30 ]; then
      echo "Lost sight of run $run_id: $answer" >&2
      exit 1
    fi
    continue
  fi
  unanswered=0
  state=$(jqr .data.status <<<"$answer")
  echo "$(date +%H:%M:%S) $state $(jqr '.data.counts | tojson' <<<"$answer")"
  [ "$state" = running ] || break
  # Still running, with no process working on it: a restart cut it short. The
  # same request resumes it.
  if [ "$(jqr .data.active <<<"$answer")" = false ]; then
    call POST "$API/runs" "$body"
    echo "The run was cut short; resuming it (HTTP $status)"
  fi
done

if [ "$state" != completed ]; then
  echo "Run $run_id $state: $(jqr .data.error <<<"$answer")" >&2
  exit 1
fi
echo "Done. See $MAP"
