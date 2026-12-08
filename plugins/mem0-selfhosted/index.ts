// mem0-selfhosted — local OpenCode V2 plugin exposing Mem0 memory tools that
// talk directly to a self-hosted Mem0 server's (unversioned) REST API.
//
// Why this exists: the stock @mem0/opencode-plugin (a) is cloud-only (hardcodes
// https://api.mem0.ai and uses /v1 + /v3 routes a self-hosted Mem0 does not
// serve) and (b) is a V1-API plugin that OpenCode 2.4.4 refuses to load. This
// is a self-contained V2 plugin that speaks the self-hosted server's real routes:
//   GET    /memories?user_id=...   list
//   GET    /memories/{id}          get
//   POST   /search                 semantic search
//   POST   /memories              add  (messages[] + infer)
//   PUT    /memories/{id}         update
//   DELETE /memories/{id}         delete
//
// Config (env, with fallbacks):
//   MEM0_HOST    default http://mem0.llm.sqa.web.id
//   MEM0_API_KEY default: read from ~/.hermes/.env (MEM0_API_KEY, then the
//                HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY line)
//   MEM0_USER_ID default: $USER (must be set; no hardcoded username fallback)
//   MEM0_AGENT_ID  default: "opencode" (set on the write path so memories are
//                attributed to the opencode agent)

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function lineValue(file: string, re: RegExp): string | undefined {
  try {
    const content = readFileSync(file, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const m = line.match(re);
      if (m) {
        const v = m[1].replace(/#.*$/, "").trim().replace(/^("|')(.*)\1$/, "$2").trim();
        if (v && !v.startsWith("$")) return v;
      }
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

function resolveHost(): string {
  return (process.env.MEM0_HOST || "").trim() || "http://mem0.llm.sqa.web.id";
}
function resolveKey(): string {
  const env = (process.env.MEM0_API_KEY || "").trim();
  if (env) return env;
  const hermesEnv = join(homedir(), ".hermes", ".env");
  return (
    lineValue(hermesEnv, /^MEM0_API_KEY=(.*)$/) ??
    lineValue(hermesEnv, /^HERMES_CUSTOM_LLM_SQA_WEB_ID_4A191BB4_API_KEY=(.*)$/) ??
    ""
  );
}
function resolveUserId(): string {
  const v = (process.env.MEM0_USER_ID || "").trim();
  if (v) return v;
  const u = (process.env.USER || "").trim();
  if (u) return u;
  throw new Error("MEM0_USER_ID not set and $USER unavailable — set MEM0_USER_ID to a real, stable id");
}
function resolveAgentId(): string {
  return (process.env.MEM0_AGENT_ID || "").trim() || "opencode";
}

async function api(path: string, method: string, body?: unknown, signal?: AbortSignal) {
  const key = resolveKey();
  if (!key) throw new Error("MEM0_API_KEY not set and no key found in ~/.hermes/.env");
  const res = await fetch(resolveHost() + path, {
    method,
    signal,
    headers: { "X-API-Key": key, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) throw new Error(`Mem0 ${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

const short = (r: any) => ({ id: r.id, memory: r.memory, score: r.score ?? undefined });
const obj = (props: Record<string, any>, required: string[]) => ({
  type: "object",
  properties: props,
  required,
  additionalProperties: false,
});

export default {
  id: "mem0-selfhosted",
  async setup(ctx: any) {
    const tools: any[] = [
      {
        name: "mem0_add",
        description:
          "Store a memory in self-hosted Mem0. infer=true runs LLM fact-extraction; false (default) stores verbatim.",
        input: obj({ content: { type: "string" }, infer: { type: "boolean" } }, ["content"]),
        async execute(input: any, context: any) {
          const res = await api(
            "/memories",
            "POST",
            { messages: [{ role: "user", content: input.content }], user_id: resolveUserId(), agent_id: resolveAgentId(), infer: input.infer ?? false },
            context?.signal,
          );
          const results = res?.results ?? [];
          if (!results.length) return { content: "Accepted; server returned no extracted memories." };
          return { content: JSON.stringify(results, null, 2) };
        },
      },
      {
        name: "mem0_search",
        description: "Semantic search across self-hosted Mem0 memories for the current user.",
        input: obj({ query: { type: "string" }, limit: { type: "number" } }, ["query"]),
        async execute(input: any, context: any) {
          const res = await api("/search", "POST", { query: input.query, user_id: resolveUserId(), limit: input.limit ?? 5 }, context?.signal);
          const results = res?.results ?? [];
          if (!results.length) return { content: "No memories found." };
          return { content: JSON.stringify(results.map(short), null, 2) };
        },
      },
      {
        name: "mem0_list",
        description: "List self-hosted Mem0 memories for the current user.",
        input: obj({ limit: { type: "number" } }, []),
        async execute(input: any, context: any) {
          const q = input.limit ? `&limit=${input.limit}` : "";
          const res = await api(`/memories?user_id=${encodeURIComponent(resolveUserId())}${q}`, "GET", undefined, context?.signal);
          const results = res?.results ?? [];
          return { content: JSON.stringify(results.map(short), null, 2) };
        },
      },
      {
        name: "mem0_get",
        description: "Get a single self-hosted Mem0 memory by ID.",
        input: obj({ id: { type: "string" } }, ["id"]),
        async execute(input: any, context: any) {
          const res = await api(`/memories/${input.id}`, "GET", undefined, context?.signal);
          return { content: JSON.stringify(res, null, 2) };
        },
      },
      {
        name: "mem0_update",
        description: "Update a self-hosted Mem0 memory's text by ID.",
        input: obj({ id: { type: "string" }, text: { type: "string" } }, ["id", "text"]),
        async execute(input: any, context: any) {
          await api(`/memories/${input.id}`, "PUT", { text: input.text }, context?.signal);
          return { content: `Updated memory ${input.id}.` };
        },
      },
      {
        name: "mem0_delete",
        description: "Delete a self-hosted Mem0 memory by ID.",
        input: obj({ id: { type: "string" } }, ["id"]),
        async execute(input: any, context: any) {
          await api(`/memories/${input.id}`, "DELETE", undefined, context?.signal);
          return { content: `Deleted memory ${input.id}.` };
        },
      },
    ];

    if (ctx?.tool?.transform) {
      await ctx.tool.transform((editor: any) => {
        for (const t of tools) editor.add(t);
      });
    } else {
      // Fallback: some OpenCode builds expose the V1-style tool map on the plugin.
      console.error("[mem0-selfhosted] ctx.tool.transform unavailable; plugin registered no tools");
    }
  },
};
