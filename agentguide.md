# agentguide.md — Installing & deploying the Mem0 plugin for a self-hosted server

Guide for **agents** (and operators) wiring **Hermes Agent** — or **OpenCode** — to
a **self-hosted Mem0 server** that sits behind a **LiteLLM-fronted gate**.
Every step has a verification gate. Verified end-to-end on a working setup
(2026-12-08). Read top to bottom; do not skip the verification gates.

> Quick path: jump to **§5 Deploy** and **§6 Verify**.
> Full reference (all pitfalls, troubleshooting table): [`docs/integration-guide.md`](docs/integration-guide.md).

## 0. What you are wiring up

| What | Value |
|---|---|
| Mem0 server (the one you want) | `http://mem0.llm.sqa.web.id` (plain **HTTP**) |
| LLM proxy (NOT the Mem0 server) | `https://llm.sqa.web.id` |
| Auth | `X-API-Key: <key>` header — a **LiteLLM key** |
| Routes | **not** under `/v1/`: `/memories`, `/memories/{id}`, `/search`, `/entities`, `/api-keys` |
| No health route | there is **no** `/health` — confirm liveness via the working API calls |

**The key gotcha (read first).** The auth key is a **LiteLLM key**, and different
subdomains front **different LiteLLM key stores**. A key valid on
`llm.sqa.web.id` is **not** valid on `mem0.llm.sqa.web.id`. Use the
**Hermes-specific** key (the one distinct from any other agent's key — e.g.
opencode's key will **not** work here). Always verify the key against the
**exact** target host before configuring (§4).

## 1. Which plugin you need

| Client | Plugin | Needs a patch? |
|---|---|---|
| **Hermes Agent** | the community `mem0` plugin (maintained by mem0ai) | **No** — auto-detects the self-hosted backend whenever `MEM0_HOST` is set |
| **OpenCode** | stock `@mem0/opencode-plugin` | **Yes** — see the patch in §3 |

- **Hermes:** the stock plugin works as-is. It picks the self-hosted backend
  automatically when `MEM0_HOST` is set (default mode is `platform`/cloud, but
  host wins). `MEM0_MODE` is not needed.
- **OpenCode:** the stock `@mem0/opencode-plugin` is **cloud-only** (hardcodes
  `https://api.mem0.ai` and uses `/v1` + `/v3` routes a self-hosted Mem0 does not
  serve) **and** is a V1-API plugin that OpenCode 2.4.4 refuses to load. The
  patch in §3 is a self-contained V2 plugin that speaks the self-hosted server's
  real routes.

## 2. Prerequisites

```
# 1. A working self-hosted Mem0 server reachable at the host in §0
# 2. The Hermes-specific LiteLLM key present in ~/.hermes/.env, e.g. as:
#    HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY=<key>
# 3. (Hermes) the mem0 plugin installed:
hermes plugins list | grep -i mem0        # or: hermes plugins install mem0
```

Note: the first `hermes memory status` after enabling may install the mem0ai SDK
dependencies and take a while — give it up to ~10 minutes.

## 3. The patch (OpenCode)

The patch is [`plugins/mem0-selfhosted/index.ts`](plugins/mem0-selfhosted/index.ts)
in this repo. It is a self-contained OpenCode **V2** plugin exposing six memory
tools that talk **directly** to the self-hosted server's unversioned REST API:

| Tool | Server call | Purpose |
|---|---|---|
| `mem0_add` | `POST /memories` (`messages[]` + `infer`) | store (verbatim, or LLM-extract) |
| `mem0_search` | `POST /search` | semantic search |
| `mem0_list` | `GET /memories?user_id=...` | list |
| `mem0_get` | `GET /memories/{id}` | fetch one by ID |
| `mem0_update` | `PUT /memories/{id}` | update text by ID |
| `mem0_delete` | `DELETE /memories/{id}` | delete by ID |

Config (env, with fallbacks): `MEM0_HOST` (default
`http://mem0.llm.sqa.web.id`), `MEM0_API_KEY` (falls back to reading
`~/.hermes/.env`), `MEM0_USER_ID` (default `$USER`), `MEM0_AGENT_ID`
(default `opencode`, so writes are attributed to the opencode agent).

**Install the patch:**
```
# 1. copy the plugin into opencode's plugins dir
mkdir -p ~/.config/opencode/plugins/mem0-selfhosted
cp plugins/mem0-selfhosted/index.ts ~/.config/opencode/plugins/mem0-selfhosted/
# 2. register it in ~/.config/opencode/opencode.jsonc under "plugins"
#    (replace the stock cloud-only plugin entry with the local one):
#    "plugins": [ "./plugins/mem0-selfhosted" ]
# 3. restart opencode; the six mem0_* tools should appear
```

> **Do NOT** keep the stock `@mem0/opencode-plugin` entry alongside the patch —
> it is cloud-only and will fight the local one. The patch fully replaces it.

## 4. Verify the key against the exact host (do NOT skip)

```
KEY=*** '^HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY' ~/.hermes/.env | cut -d= -f2)
curl -s -m 10 -o /dev/null -w "%{http_code}" -H "X-API-Key: $KEY" http://mem0.llm.sqa.web.id/memories
# expect 200
```
- `401` with `{"detail":"LiteLLM auth failed: key invalid (HTTP 403)"}` → key-store
  mismatch or rotated key. Re-read the key from its source of truth and retry.
- `000` / curl exit 60 → TLS failure (expected); use `http://`.

Confirm it is really the Mem0 server (not the LLM proxy) by the response shape:
```
curl -s -m 10 -H "X-API-Key: $KEY" http://mem0.llm.sqa.web.id/memories | head -c 200
# expect {"results":[{... "memory": ...}]}
```
The LLM proxy, by contrast, serves `/v1/models` (an LLM model list) and its
`/search` demands a `search_tool_name` parameter — if you see that, you are on the
wrong host.

**Or just run the bundled verifier:**
```
scripts/verify.sh
# expect: gate1 200, gate2 "results" shape, gate3 live search hits
```

## 5. Deploy (write config + activate)

**Requisite (do not skip) — pin the identity first.** Before deploying or
activating, you MUST state a real, stable identity for both the user and the
agent. This is a hard prerequisite, not an optional default:

- `MEM0_USER_ID` — a real, stable id (e.g. your OS username). **Do NOT** use the literal
  `hermes-user`; the plugin treats it as UNSET and falls back to a gateway-native
  id (e.g. `uid:1000`), which silently splits your memory namespace.
- `MEM0_AGENT_ID` — the agent name writes are attributed to (`hermes` /
  `opencode`). Defaults exist (`$USER` / `opencode`), but pin them explicitly so the
  namespace is unambiguous and multi-agent sharing is predictable.

Skip this and deployment "works" but memories land in an unexpected namespace and
your searches miss them. Pin both before writing the config.

**Option A — the secret-safe script (recommended):**
```
scripts/setup-env.sh <your-username>     # reads the source key, writes the MEM0 block, verifies by length
```

**Option B — append to `~/.hermes/.env` by hand:**
```
MEM0_HOST=http://mem0.llm.sqa.web.id
MEM0_API_KEY=<the Hermes-specific LiteLLM key>
MEM0_USER_ID=<a real, stable id, e.g. your OS username>
MEM0_TELEMETRY=false
```

Notes:
- `MEM0_MODE` is **not** needed (host wins over the default platform mode).
- `MEM0_USER_ID` **must** be a real id (see the Requisite above). The literal
  `hermes-user` is a placeholder the plugin treats as UNSET and falls back to a
  gateway-native id (e.g. `uid:1000`), which silently splits your memory namespace.
  Pin a real id.
- `MEM0_TELEMETRY=false` disables the mem0ai SDK's anonymous PostHog telemetry.
- **Secret-redaction gotcha:** the approval layer rewrites command text matching a
  `<SECRET_NAME>=<value>` pattern and can silently store the literal `***` instead
  of the key. `scripts/setup-env.sh` builds the variable name by string
  concatenation and verifies the stored value by length to avoid this. If you write
  the line by hand, verify the stored key's **length** afterward.

**Activate the provider (Hermes):**
```
hermes config set memory.provider mem0
hermes memory status        # expect: Provider: mem0, available ✓
```

## 6. Verify end-to-end in a FRESH session

The `mem0_*` tools only exist in sessions started **after** activation — the
current session's toolset is fixed. Use a one-shot session:
```
hermes chat -q "Use the mem0_search tool to search for '<something known stored>'. Report the exact memory text and ID, or say NOT FOUND. Do not use any other tools."
```
Cross-check against the server directly (independent confirmation):
```
curl -s -m 15 -X POST -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"query":"<same query>","user_id":"<your MEM0_USER_ID>","limit":3}' \
  http://mem0.llm.sqa.web.id/search
```
Both must return the same memory. If the plugin says NOT FOUND but the server has
it, your `MEM0_USER_ID` is not what you think (§5 note).

**Full function matrix (all verified 2026-12-08):**

| Function | How to exercise | Verified |
|---|---|---|
| add | `mem0_add` tool / `POST /memories` | ✓ |
| search | `mem0_search` tool / `POST /search` | ✓ |
| list | `mem0_list` tool / `GET /memories` | ✓ |
| get | `mem0_get` tool / `GET /memories/{id}` | ✓ |
| update | `mem0_update` tool / `PUT /memories/{id}` | ✓ |
| delete | `mem0_delete` tool / `DELETE /memories/{id}` | ✓ |

## 7. What you get once active

- **Automatic:** every turn synced to Mem0 (server-side LLM fact extraction +
  dedup); relevant memories prefetched into context before each turn; extraction at
  session end; built-in memory writes mirrored to Mem0.
- **Tools (new sessions):** `mem0_search` (semantic search), `mem0_add` (verbatim
  store), `mem0_update`, `mem0_delete` (by ID); the opencode patch adds
  `mem0_list` and `mem0_get`.
- Built-in `MEMORY.md` / `USER.md` keep working alongside; only one external
  provider at a time.
- `sync_max_chars` (default 450) caps each synced message; raise in
  `$HERMES_HOME/mem0.json` only if you use a large-context embedder.

## 8. Pitfalls (all hit in the reference setup)

1. **TLS cert mismatch** — `https://mem0.llm.sqa.web.id` fails (curl exit 60); the
   cert is a wildcard that does not match this subdomain. Use plain `http://`.
2. **Wrong host** — `llm.sqa.web.id` (the LLM proxy) does NOT serve Mem0 routes;
   `/memories` 404s there. The Mem0 server is on the `mem0.` subdomain.
3. **Key-store mismatch across subdomains** — a key valid on one subdomain can be
   rejected on another. Always verify against the exact host (§4).
4. **Key rotation** — keys on this gate get rotated; if a working setup starts
   401-ing, re-read the key, re-verify, re-write `MEM0_API_KEY`.
5. **Secret-redaction corruption of config writes** — see §5 note; verify by length.
6. **`MEM0_USER_ID=hermes-user` is a no-op** — placeholder → wrong namespace; pin a
   real id.
7. **Never print keys** — keep the key in a file, reference via command
   substitution, verify by length not value.
8. **Stale-session confusion** — if `mem0_*` tools are missing, your session
   predates activation; test in a fresh `hermes chat -q` session.

## 9. Quick troubleshooting table

| Symptom | Cause | Fix |
|---|---|---|
| curl exit 60 on the mem0 host | wildcard TLS cert mismatch | use `http://` (pitfall 1) |
| `/v1/models` lists LLM models; `/memories` 404 | pointed at the LLM proxy | use `mem0.llm.sqa.web.id` (pitfall 2) |
| 401 `key invalid (HTTP 403)` | key not in this subdomain's store, or rotated | re-read key from source of truth (pitfalls 3, 4) |
| plugin 401s but curl with the real key works | `.env` entry corrupted to literal `***` | re-write via name concatenation, verify length (pitfall 5) |
| plugin search NOT FOUND but server has the memory | `MEM0_USER_ID` placeholder → wrong namespace | pin a real user id (pitfall 6) |
| `mem0_*` tools missing | session predates activation | test in a fresh session (pitfall 8) |
| `hermes memory status` hangs | first run installs mem0ai SDK deps | wait up to ~10 min |
| opencode `@mem0/opencode-plugin` not loading | stock plugin is cloud-only + V1-API, refused by OpenCode 2.4.4 | use the patch in §3 |

## 10. Note on multi-agent memory sharing

An OpenCode agent can be registered to the **same** Mem0 server, but the stock
`@mem0/opencode-plugin` is cloud-only — without the patch in §3, opencode is **not
writing** to the self-hosted server and does **not** share memory with Hermes.
Once the patch is active, both write to the same server; they share a namespace
only when `MEM0_USER_ID` matches, and writes are attributed by `MEM0_AGENT_ID`
(`hermes` vs `opencode`). Verify with a live search that the expected `agent_id`
is present before assuming sharing.
