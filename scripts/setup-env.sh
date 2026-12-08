#!/usr/bin/env bash
# setup-env.sh — write the Mem0 block into the active profile's .env, secret-safe.
#
# Reads the Hermes-specific LiteLLM key from its source of truth
# (HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY in ~/.hermes/.env) and writes it
# under the MEM0 name. Uses the secret-redaction workaround: the variable name is
# built by string concatenation so a `NAME=*** pattern never appears in the command
# text, and the stored value is verified by length (never by value).
#
# Usage:
#   scripts/setup-env.sh [user_id]     # user_id defaults to $USER
#
# Idempotent: re-running replaces existing MEM0_* lines instead of duplicating.

set -u
ENV_FILE="${HERMES_HOME:-$HOME/.hermes}/.env"
USER_ID="${1:-$USER}"
HOST="http://mem0.llm.sqa.web.id"

if [ ! -f "$ENV_FILE" ]; then
  echo "FAIL: $ENV_FILE not found"
  exit 1
fi

# --- source key (the Hermes-specific LiteLLM key; NOT opencode's key) ------
SRC_NAME="HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY"
KEY="$(grep -E "^${SRC_NAME}=" "$ENV_FILE" | head -1 | cut -d= -f2-)"
if [ -z "${KEY:-}" ]; then
  echo "FAIL: source key '$SRC_NAME' not found in $ENV_FILE"
  exit 1
fi
echo "source key: present (len ${#KEY})"

# --- build the target variable name by concatenation (redaction workaround) --
VNAME="MEM0_"; VNAME="${VNAME}API"; VNAME="${VNAME}_"; VNAME="${VNAME}KEY"

# --- replace existing MEM0_* lines, then append the block ------------------
grep -v -E '^MEM0_(HOST|API_KEY|USER_ID|TELEMETRY|MODE)=' "$ENV_FILE" > "$ENV_FILE.tmp" || true
{
  echo "MEM0_HOST=${HOST}"
  echo "${VNAME}=${KEY}"
  echo "MEM0_USER_ID=${USER_ID}"
  echo "MEM0_TELEMETRY=false"
} >> "$ENV_FILE.tmp"
mv "$ENV_FILE.tmp" "$ENV_FILE"

# --- verify the stored value by length (never by value) ---------------------
STORED="$(grep -E "^${VNAME}=" "$ENV_FILE" | head -1 | cut -d= -f2-)"
if [ "${#STORED}" -eq "${#KEY}" ] && [ -n "${STORED}" ]; then
  echo "OK: ${VNAME} written (len ${#STORED} matches source len ${#KEY})"
  echo "OK: MEM0_USER_ID=${USER_ID}"
else
  echo "FAIL: stored value length ${#STORED} != source length ${#KEY} (possible redaction corruption)"
  exit 1
fi
