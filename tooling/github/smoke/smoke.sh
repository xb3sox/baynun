#!/usr/bin/env bash
# Post-deploy smoke test of a deployed web app (issue #134): /api/health
# (liveness), /api/ready (database) and one public page must answer 200.
# Used by the `CD / Smoke test` action (./action.yml) and by hand after a
# deploy or in the local dry run (docs/runbooks/deploy.md):
#
#   tooling/github/smoke/smoke.sh https://staging.example.com
#
# Env: SMOKE_ATTEMPTS (tries per path, default 20), SMOKE_INTERVAL (seconds
# between tries, default 6). Exits 1 when any path fails, 2 on bad usage.
set -euo pipefail

if [ "$#" -ne 1 ] || ! [[ "$1" =~ ^https?://[^/]+/?$ ]]; then
  echo "usage: $0 <origin, e.g. https://staging.example.com>" >&2
  exit 2
fi

base="${1%/}"
attempts="${SMOKE_ATTEMPTS:-20}"
interval="${SMOKE_INTERVAL:-6}"
if ! [[ "$attempts" =~ ^[1-9][0-9]*$ && "$interval" =~ ^[0-9]+$ ]]; then
  echo "SMOKE_ATTEMPTS must be a positive integer and SMOKE_INTERVAL a non-negative integer" >&2
  exit 2
fi

body=$(mktemp)
trap 'rm -f "$body"' EXIT

# A path passes on HTTP 200 whose body contains $2 (when given). A new
# revision may still be starting, so each path is retried.
check() {
  local path="$1" expect="$2" code="" i
  for ((i = 1; i <= attempts; i++)); do
    code=$(curl -sS -o "$body" -w '%{http_code}' --max-time 15 "$base$path" || true)
    if [ "$code" = 200 ] && { [ -z "$expect" ] || grep -qF -- "$expect" "$body"; }; then
      echo "✅ $path $code"
      return 0
    fi
    [ "$i" -lt "$attempts" ] && sleep "$interval"
  done
  echo "::error::$path answered ${code:-no response} (expected 200${expect:+ with $expect})"
  return 1
}

failed=0
check /api/health '"status":"ok"' || failed=1
check /api/ready '"status":"ok"' || failed=1
check /ar '' || failed=1
exit "$failed"
