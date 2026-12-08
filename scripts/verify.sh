#!/usr/bin/env bash
# verify.sh — health + auth + route + live-search verification for the self-hosted
# Mem0 server behind the LiteLLM gate.
#
# Usage:
#   scripts/verify.sh                 # key read from ~/.hermes/.env (MEM0_API_KEY)
#   scripts/verify.sh <key>           # key passed explicitly (not recommended)
#
# Exits 0 only if every gate passes. No key value is ever printed.

set -u
HOST="${MEM0_HOST:-http://mem0.llm.sqa.web.id}"
USER_ID="${MEM0_USER_ID:-$USER}"

# --- resolve the key (never print it) ---------------------------------------
if [ "$#" -ge 1 ] && [ -n "${1:-}" ]; then
  KEY="$1"
else
  ENV_FILE="${HERMES_HOME:-$HOME/.hermes}/.env"
  if [ -f "$ENV_FILE" ]; then
    KEY="$(grep -E '^MEM0_API_KEY=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
  fi
fi
if [ -z "${KEY:-}" ]; then
  echo "FAIL: no key found (set MEM0_API_KEY in $ENV_FILE or pass it as arg 1)"
  exit 1
fi
echo "key: present (len ${#KEY})"

fail=0

# --- gate 1: server up + auth passes ---------------------------------------
code="$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H "X-API-Key: $KEY" "$HOST/memories")"
echo "gate1 /memories auth: HTTP $code"
[ "$code" = "200" ] || { echo "  FAIL: expected 200"; fail=1; }

# --- gate 2: it is really a Mem0 server (response shape) -------------------
body="$(curl -s -m 10 -H "X-API-Key: $KEY" "$HOST/memories?limit=1" 2>/dev/null)"
if echo "$body" | grep -q '"results"'; then
  echo "gate2 response shape: OK (has \"results\")"
else
  echo "gate2 response shape: FAIL (no \"results\" — wrong host or bad key)"
  fail=1
fi
# guard: if we are pointed at the LLM proxy instead of the Mem0 server
if curl -s -m 8 -H "X-API-Key: $KEY" "$HOST/v1/models" 2>/dev/null | grep -q '"data"'; then
  echo "gate2 WARNING: /v1/models returns an LLM model list — you may be on the LLM proxy, not the Mem0 server"
fi

# --- gate 3: live search round-trip ---------------------------------------
sbody="$(curl -s -m 15 -X POST -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d "{\"query\":\"mem0 integration\",\"user_id\":\"$USER_ID\",\"limit\":3}" \
  "$HOST/search" 2>/dev/null)"
if echo "$sbody" | grep -q '"results"'; then
  n="$(echo "$sbody" | grep -o '"id"' | wc -l | tr -d ' ')"
  echo "gate3 live search: OK ($n result id(s) for user '$USER_ID')"
else
  echo "gate3 live search: FAIL (no results — check MEM0_USER_ID / key)"
  fail=1
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "RESULT: ALL GATES PASSED — Mem0 server is up, auth works, routes are live."
else
  echo "RESULT: FAILED — see gates above."
fi
exit "$fail"
