# Connecting Hermes Agent to a Self-Hosted Mem0 (behind a LiteLLM gate)

A reproducible guide + scripts for wiring **Hermes Agent** to a **self-hosted
Mem0 server** that sits behind a **LiteLLM-fronted gate**. Verified end-to-end
on a working setup (2026-12-07).

## TL;DR

| What | Value |
|---|---|
| Mem0 server (the one you want) | `http://mem0.llm.sqa.web.id` (plain **HTTP**) |
| LLM proxy (NOT the Mem0 server) | `https://llm.sqa.web.id` |
| Auth | `X-API-Key: <key>` header — a **LiteLLM key** |
| Hermes API key | the **Hermes-specific** LiteLLM key in `~/.hermes/.env` |
| User id | a real, stable id (e.g. your OS username / `$USER`) — **NOT** the placeholder `hermes-user` |

## The key gotcha (read this first)

The auth key is a **LiteLLM key**, and **different subdomains front different
LiteLLM key stores**. A key that works on the LLM proxy
(`llm.sqa.web.id`) is **not** valid on the Mem0 server
(`mem0.llm.sqa.web.id`), and vice versa. Use the **Hermes-specific** key — the
one distinct from any other agent's key (e.g. opencode's key will **not** work
here). Always verify the key against the **exact** target host before configuring
(Step 2, or `scripts/verify.sh`).

## Repo layout

```
README.md                          this guide
agentguide.md                      AGENT guide: install + deploy the plugin, the patch, connect to the server
docs/integration-guide.md          full step-by-step reference (pitfalls, troubleshooting)
plugins/mem0-selfhosted/index.ts   the patch: self-hosted V2 plugin (replaces the cloud-only @mem0/opencode-plugin)
scripts/verify.sh                  health + auth + route + live-search verification
scripts/setup-env.sh              writes the ~/.hermes/.env block (secret-safe)
```

> **Agents:** read [`agentguide.md`](agentguide.md) for the full install → deploy →
> verify walkthrough, including the OpenCode patch and the LiteLLM key gotcha.

## Quick start

1. **Confirm the plugin is installed**
   ```
   hermes plugins list | grep -i mem0        # or: hermes plugins install mem0
   ```
2. **Verify the key against the exact host** (do NOT skip)
   ```
   scripts/verify.sh
   ```
   Expected: `200` on `/memories`, a `{"results":[...]}` body, and a live search hit.
3. **Requisite — pin the identity (do not skip).** Set a real, stable `MEM0_USER_ID`
   (e.g. your OS username / `$USER`; **not** the `hermes-user` placeholder). Writes are attributed to
   agent `hermes` (Hermes) / `opencode` (the patch); pin `MEM0_AGENT_ID` if you need
   a specific attribution. Skip this and memories land in an unexpected namespace.
4. **Write the config** (or run `scripts/setup-env.sh`)
   ```
   MEM0_HOST=http://mem0.llm.sqa.web.id
   MEM0_API_KEY=*** Hermes-specific LiteLLM key>
   MEM0_USER_ID=<a real, stable id, e.g. your OS username>
   MEM0_TELEMETRY=false
   ```
5. **Activate the provider**
   ```
   hermes config set memory.provider mem0
   hermes memory status        # expect: Provider: mem0, available ✓
   ```
6. **Verify end-to-end in a FRESH session** (the `mem0_*` tools only exist in
   sessions started after activation)
   ```
   hermes chat -q "Use the mem0_search tool to search for '<something known stored>'. Report the exact memory text and ID, or say NOT FOUND."
   ```

## What you get once active

- Every turn is synced to Mem0 (server-side LLM fact extraction + dedup); relevant
  memories are prefetched into context before each turn.
- Tools (new sessions): `mem0_search` (semantic search), `mem0_add` (verbatim
  store), `mem0_update`, `mem0_delete` (by ID).
- Built-in `MEMORY.md` / `USER.md` keep working alongside; only one external
  provider at a time.

## Notes on this specific setup

- **Routes are not under `/v1/`.** This LiteLLM-fronted server exposes
  `/memories`, `/memories/{id}`, `/memories/{id}/history`, `/search`, `/entities`,
  `/api-keys` directly. There is **no** `/health` route — liveness is confirmed via
  the working API calls (see `scripts/verify.sh`).
- **TLS.** `https://mem0.llm.sqa.web.id` fails (curl exit 60) — the cert is a
  wildcard that does not match this subdomain. Use plain `http://`.
- **Keys rotate.** If a working setup starts 401-ing, re-read the key from its
  source of truth, re-verify, and re-write `MEM0_API_KEY`.
- **`MEM0_USER_ID` must be real.** The literal `hermes-user` is a placeholder the
  plugin treats as UNSET and falls back to a gateway-native id (e.g. `uid:1000`),
  which silently splits your memory namespace. Pin a real id (e.g. your OS username).
- **opencode is a separate client.** An opencode agent can be registered to the
  same Mem0 server, but the `@mem0/opencode-plugin` may not be active — opencode
  and Hermes do **not** share memory unless the plugin is wired up and writing.
  Verify with a live search that the expected `agent_id` is present.

## Full reference

See [`docs/integration-guide.md`](docs/integration-guide.md) for the complete
step-by-step with per-step verification gates, all 8 pitfalls, and a troubleshooting
table.

## Security

No secret values are committed. The key is referenced **by name only**
(`HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY`) and read from
`~/.hermes/.env` at runtime via command substitution. Never print the key; verify
by length, not by value.
