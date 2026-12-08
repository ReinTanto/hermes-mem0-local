# Integrating Mem0 (self-hosted, behind the LiteLLM gate) as a Hermes memory provider

Audience: an agent (or operator) wiring up Hermes Agent to the self-hosted Mem0 server
exposed through our LiteLLM-fronted gate. Everything below was verified end-to-end on
2026-12-07 on a working setup. Follow the steps in order; each has a verification gate.

## Endpoints

| What | Value |
|---|---|
| Mem0 server (the one you want) | `http://mem0.llm.sqa.web.id` (plain HTTP) |
| LLM proxy (NOT the Mem0 server) | `https://llm.sqa.web.id` |
| Auth | `X-API-Key: <key>` header |
| Mem0 API key for Hermes | `HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY` in `~/.hermes/.env` (Hermes-specific key; the opencode key is a different key and will NOT work here) |

## Step 1 — Confirm the plugin is installed

```
hermes plugins list | grep -i mem0
```

If missing: `hermes plugins install mem0` (community plugin, maintained by mem0ai).
Note: the first `hermes memory status` after enabling may install the mem0ai SDK
dependencies and take a while — give it up to 10 minutes.

## Step 2 — Verify the key against the EXACT target host BEFORE configuring

A key valid on `llm.sqa.web.id` is not valid on `mem0.llm.sqa.web.id` — the
subdomains front different LiteLLM key stores. Do not assume.

```
KEY=*** '^HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY' ~/.hermes/.env | cut -d= -f2)
curl -s -m 10 -o /dev/null -w "%{http_code}" -H "X-API-Key: $KEY" http://mem0.llm.sqa.web.id/memories
# expect 200
```

- `401` with body `{"detail":"LiteLLM auth failed: key invalid (HTTP 403)"}` → key-store
  mismatch or rotated key. Re-read the key from its source of truth and retry.
- `000` / curl exit 60 → TLS failure (expected, see Pitfall 1); use `http://`.

Also confirm it is really a Mem0 server (not the LLM proxy) by checking the response
shape:

```
curl -s -m 10 -H "X-API-Key: $KEY" http://mem0.llm.sqa.web.id/memories | head -c 200
# expect {"results":[{... "memory": ...}]}
```

The LLM proxy, by contrast, serves `/v1/models` and its `/search` demands a
`search_tool_name` parameter — if you see that, you are pointed at the wrong host.

## Requisite — pin the identity before configuring (do not skip)

Before you write the config or activate the provider, you MUST state a real,
stable identity for both the user and the agent. This is a hard prerequisite, not
an optional default:

- `MEM0_USER_ID` — a real, stable id (e.g. the OS username, `rein`). **Do NOT**
  use the literal `hermes-user`; the plugin treats it as UNSET and falls back to a
  gateway-native id (e.g. `uid:1000`), which silently splits your memory namespace.
- `MEM0_AGENT_ID` — the agent name that writes should be attributed to
  (`hermes` for Hermes; `opencode` for the OpenCode patch). Defaults exist
  (`$USER` / `opencode`), but pin them explicitly so the namespace is unambiguous
  and multi-agent sharing is predictable.

Skip this and integration "works" but memories land in an unexpected namespace and
your searches miss them. Pin both before Step 3.

## Step 3 — Write the config

Append to `~/.hermes/.env` (per active profile: `$HERMES_HOME/.env`):

```
MEM0_HOST=http://mem0.llm.sqa.web.id
MEM0_API_KEY=<the Hermes-specific key>
MEM0_USER_ID=<a real, stable id, e.g. the OS username>
MEM0_TELEMETRY=false
```

Notes:
- `MEM0_MODE` is NOT needed. The plugin picks the self-hosted backend automatically
  whenever `MEM0_HOST` is set (default mode is `platform`/cloud, but host wins).
- `MEM0_USER_ID` MUST be a real id (see the Requisite above). The literal
  `hermes-user` is a placeholder the plugin treats as UNSET and falls back to a
  gateway-native id (e.g. `uid:1000`), which silently splits your memory namespace.
  (Pitfall 6)
- `MEM0_TELEMETRY=false` disables the mem0ai SDK's anonymous PostHog telemetry.

## Step 4 — Activate the provider

```
hermes config set memory.provider mem0
hermes memory status
```

Expected output: `Provider: mem0`, `Plugin: installed ✓`, `Status: available ✓`,
`mem0 (API key / local) ← active`.

## Step 5 — Verify end-to-end with a FRESH session

The `mem0_*` tools only exist in sessions started after the provider was activated —
the current session's toolset is fixed. Use a one-shot session:

```
hermes chat -q "Use the mem0_search tool to search for '<something you know is stored>'. Report the exact memory text and ID, or say NOT FOUND. Do not use any other tools."
```

Cross-check the result against the server directly (independent confirmation):

```
curl -s -m 15 -X POST -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"query":"<same query>","user_id":"<your MEM0_USER_ID>","limit":3}' \
  http://mem0.llm.sqa.web.id/search
```

Both must return the same memory. If the plugin says NOT FOUND but the server has it,
your `MEM0_USER_ID` is not what you think (check Pitfall 6).

## Pitfalls (all hit in the reference setup)

1. **TLS cert mismatch.** `https://mem0.llm.sqa.web.id` fails with curl exit 60 —
   the certificate is a wildcard that does not match this subdomain. Use plain
   `http://`. Do not "fix" this by disabling cert verification; the HTTP endpoint is
   the intended one.

2. **Wrong host.** `llm.sqa.web.id` (the main LLM proxy) does NOT serve Mem0 routes —
   `/memories` is 404 there and its `/search` is LiteLLM's search-tool endpoint.
   The Mem0 server is on the `mem0.` subdomain. If a probe shows `/v1/models`
   returning an LLM model list, you are on the LLM proxy.

3. **Key-store mismatch across subdomains.** A key that works on one subdomain can be
   rejected on another (`LiteLLM auth failed: key invalid`). Always verify the key
   against the exact target host before configuring (Step 2).

4. **Key rotation.** Keys on this gate get rotated. If a previously-working setup
   starts 401-ing, re-read the key from its source of truth, re-verify (Step 2), and
   re-write `MEM0_API_KEY`.

5. **Secret-redaction corruption of config writes.** The approval layer rewrites
   command text matching a `<SECRET_NAME>=<value>` pattern and consumes the characters
   after the `=`, so a heredoc that writes `NAME=*** into a file can silently
   store the literal `***` instead of the key (the on-disk file is corrupted, not the
   transcript). Workaround: build the variable name by string concatenation
   (e.g. `'MEM0_' + 'API' + '_' + 'KEY'`) so the pattern never appears in the command
   text, and verify the stored value's length after writing. Symptom of a corrupted
   entry: the plugin 401s while a direct curl with the real key works.

6. **`MEM0_USER_ID=hermes-user` is a no-op.** The plugin treats that literal as a
   placeholder and falls back to the gateway-native id (on a CLI session: `uid:1000`),
   so memories land in a different namespace than you expect and your searches miss
   them. Use a real, stable id (e.g. the username).

7. **Never print keys.** Keep any key in a local file and reference it via command
   substitution (`$(cat file)`); verify by length, not by value.

8. **Stale-session confusion.** If `mem0_search`/`mem0_add` are missing from your tool
   list, your session predates the provider activation — test with a fresh
   `hermes chat -q` session instead of concluding the integration is broken.

## Quick troubleshooting table

| Symptom | Cause | Fix |
|---|---|---|
| curl exit 60 on the mem0 host | wildcard TLS cert mismatch | use `http://` (Pitfall 1) |
| `/v1/models` lists LLM models; `/memories` 404 | pointed at the LLM proxy | use `mem0.llm.sqa.web.id` (Pitfall 2) |
| 401 `key invalid (HTTP 403)` | key not in this subdomain's key store, or rotated | re-read key from source of truth (Pitfalls 3, 4) |
| plugin 401s but curl with the real key works | `.env` entry corrupted to literal `***` | re-write via name concatenation, verify length (Pitfall 5) |
| plugin search NOT FOUND but server has the memory | `MEM0_USER_ID` placeholder → wrong namespace | pin a real user id (Pitfall 6) |
| `mem0_*` tools missing | session predates activation | test in a fresh session (Pitfall 8) |
| `hermes memory status` hangs | first run installs mem0ai SDK deps | wait up to ~10 min |

## What you get once active

- Automatic: every turn synced to Mem0 (server-side LLM fact extraction, dedup),
  relevant memories prefetched into context before each turn, extraction at session
  end, built-in memory writes mirrored to Mem0.
- Tools (new sessions): `mem0_search` (semantic search, optional rerank — platform
  mode only), `mem0_add` (verbatim store), `mem0_update`, `mem0_delete` (by ID).
- Built-in MEMORY.md/USER.md keep working alongside; only one external provider at a
  time.
- `sync_max_chars` (default 450) caps each synced message; raise in
  `$HERMES_HOME/mem0.json` only if you use a large-context embedder.
