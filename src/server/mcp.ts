// MCP-over-HTTP (streamable) protocol handler. Exposes Synthra's graph tools
// to Claude Code via JSON-RPC 2.0 messages POSTed to /mcp.
//
// Tools:
//   graph_continue(query)            — retrieve + pack a context bundle
//   graph_read(target)               — return source for "file" or "file::symbol"
//   graph_register_edit(files)       — Claude tells Synthra it edited files
//
// Spec: https://modelcontextprotocol.io/specification

import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { tokenizeQuery } from "../graph/rank.js";
import { retrieve } from "../graph/retrieve.js";
import type { FileNode, GraphSchema, SymbolNode } from "../graph/types.js";
import {
  type Outcome,
  type Ownership,
  type SkillScope,
  archiveMerged,
  createSkill,
  editSkill,
  findSkill,
  listPending,
  listSkills,
  listSupportFiles,
  markViewed,
  ownership,
  patchSkill,
  removeSupportFile,
  skillMdOf,
  viewSupportFile,
  waitingFor,
  writeSupportFile,
} from "../learn/skills.js";
import { fixRequestText, keepSkill, stuckSkills } from "../learn/skill-fix.js";
import { missingNow, missingRequestText } from "../learn/restore-missing.js";
import { appendAccess } from "../learn/store.js";
import type { AccessEvent } from "../learn/usage.js";
import { recallEntries, rememberEntry } from "../memory/index.js";
import type { ContextEntry, EntryAnchor, EntryKind } from "../memory/context-store.js";
import {
  type KnowledgeFile,
  type KnowledgeOp,
  type KnowledgeTarget,
  knowledgeLocation,
  readKnowledge,
  updateKnowledge,
} from "../memory/knowledge.js";
import { pack } from "../packer/index.js";
import { findTestsForFile } from "../packer/tests.js";
import { computeArsenal } from "../dashboard/arsenal.js";
import pkgJson from "../../package.json" with { type: "json" };
import { loadConfig } from "../shared/config.js";
import { pathKey } from "../shared/paths.js";
import type { ServerContext } from "./context.js";
import { rulesFooter } from "./instructions.js";
import { noteSkillSaved } from "./routes/nudge.js";
import { renderRouteReport, scoreArsenal } from "./routes/route-match.js";
import { graphExtCounts } from "./routes/route.js";

/**
 * The MCP revisions Synthra really implements, newest first. Synthra serves
 * tools only, over plain JSON responses, which all of these share. It is not
 * a 2026-07-28 server: that revision drops `initialize`, adds `server/discover`
 * and per-request `_meta`, and requires `resultType` on every result.
 */
export const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** The version to answer `initialize` with: the client's when Synthra
 *  supports it, else Synthra's newest (the spec's rule; the client then
 *  decides whether it can use it). Never an echo of a version Synthra doesn't
 *  speak. */
export function negotiateProtocol(requested: unknown): string {
  return typeof requested === "string" && SUPPORTED_PROTOCOLS.includes(requested)
    ? requested
    : (SUPPORTED_PROTOCOLS[0] as string);
}

/** Who connected to this server's tools, and when: the doctor's proof that
 *  Claude Code really loaded Synthra, not just that `.mcp.json` names it. */
export interface McpConnection {
  client: string;
  clientVersion?: string;
  protocol: string;
  /** When the handshake happened. */
  at: string;
  /** The last tools/list or tools/call. */
  lastSeen: string;
}

/** How a client reached the tools: "http" straight to /mcp (Claude Code), or
 *  "stdio" through `syn mcp` (Codex and other stdio-only clients). Each has
 *  its own record, so a Codex session never hides Claude's from the doctor. */
export type McpVia = "http" | "stdio";

export { VIA_HEADER } from "../cli/project-root.js";

const connections = new WeakMap<ServerContext, Partial<Record<McpVia, McpConnection>>>();

export function mcpConnection(ctx: ServerContext, via: McpVia = "http"): McpConnection | null {
  return connections.get(ctx)?.[via] ?? null;
}

function touch(ctx: ServerContext, via: McpVia): void {
  const c = connections.get(ctx)?.[via];
  if (c) c.lastSeen = nowIso();
}

/**
 * The tools Claude Code keeps loaded when Synthra is registered with
 * `alwaysLoad` (setting "Keep map tools loaded"): the map lookups Claude
 * should reach for first. Every other tool says `alwaysLoad: false`, so it
 * stays behind tool search either way.
 */
export const MAP_TOOLS = new Set(["graph_continue", "graph_read", "find_symbol"]);

/** The tools as `tools/list` returns them. `syn mcp` answers with this
 *  too while the project's server is down, so a client that starts first
 *  still sees the tools. */
export function listedTools() {
  return TOOLS.map((t) =>
    MAP_TOOLS.has(t.name) ? t : { ...t, _meta: { "anthropic/alwaysLoad": false } },
  );
}
// What Claude Code sees in the `initialize` handshake. This was the literal
// "0.0.1" from the first commit, never updated — the same stale value GET /
// reported until 0.32.0. Read from package.json (inlined at build time, as the
// CLI and dashboard already do) so it can't drift again.
const SERVER_INFO = {
  name: "synthra",
  version: (pkgJson as { version: string }).version,
} as const;

type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function err(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, data } };
}

function textContent(text: string) {
  return { content: [{ type: "text", text }], isError: false };
}

function errorContent(message: string) {
  return { content: [{ type: "text", text: message }], isError: true };
}

// Tools that only read. MCP clients may run these without asking: Codex
// runs a read-only tool with no approval prompt and asks for the rest (checked
// on Codex 0.160). The tools that write (graph_register_edit, context_remember,
// memory, skill_manage) carry no hint, so clients keep asking for those.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const TOOLS = [
  {
    name: "graph_continue",
    annotations: READ_ONLY,
    description:
      "Returns the project context most relevant to a query — function signatures, top function bodies, and linked test files. Use this BEFORE Grep/Glob. If `confidence` is 'high', do not call Grep/Glob for the same query.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Natural-language description of what you're looking for.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "graph_read",
    annotations: READ_ONLY,
    description:
      "Return the source code for a specific file or symbol. Target is either a project-relative file path (e.g. 'src/auth.ts') or 'file::symbol' (e.g. 'src/auth.ts::AuthService'). A symbol read also returns its dependency surface: the signatures of the symbols it calls (edit against these instead of guessing or re-reading their files) and the names of the symbols that call it. Every read also includes the CLAUDE.md files and path-scoped .claude/rules that apply to the file, which Claude Code doesn't load for this tool: follow them as you would after a Read.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: "File path or file::symbol notation." },
      },
      required: ["target"],
    },
  },
  {
    name: "graph_register_edit",
    description:
      "Tell Synthra that you (the AI) have edited these files. Lets Synthra rank them higher in subsequent retrieval and avoid surfacing stale context.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "Project-relative file paths that were edited.",
        },
      },
      required: ["files"],
    },
  },
  {
    name: "context_remember",
    description:
      "Persist a decision/task/next-step/fact/blocker into the project's branch-aware context store. Use when the user makes a decision worth keeping, identifies a TODO, or surfaces a key fact. Entries land in `.synthra/context-store.json` on the default branch, or `.synthra/branches/<sanitized>/context-store.json` on a feature branch — git-tracked, so teammates inherit them and they merge naturally.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The thing to remember (1–3 sentences)." },
        kind: {
          type: "string",
          enum: ["decision", "task", "next", "fact", "blocker"],
          description: "What kind of entry. Required.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional tags for grouping (e.g. 'auth', 'perf').",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional project-relative file paths this entry relates to. Linked files also anchor the entry: recall flags it 'possibly stale' if they change, and graph_read of those files surfaces it automatically.",
        },
      },
      required: ["text", "kind"],
    },
  },
  {
    name: "memory",
    description:
      "Keep lasting knowledge that every AI working here should see. Two small Markdown files, both loaded at the start of every session: target 'project' = `.synthra/MEMORY.md` (this project: conventions, gotchas, how to build/test/run, where things live — shared with the team in git) and target 'user' = `~/.synthra/USER.md` (the person: role, preferences, how they like to work — private to this machine, all projects). Each has a character limit (project 3,500, user 2,000 by default), so keep entries short and high-signal: one fact per entry. When a file is full, consolidate in ONE call with `operations`: 'replace' to merge overlapping entries into a shorter one, 'remove' for what no longer matters, then 'add'. Never store secrets. Not for task progress or decisions about the current work — use context_remember for those. 'read' returns the current entries.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["project", "user"],
          description: "'project' (.synthra/MEMORY.md) or 'user' (~/.synthra/USER.md).",
        },
        action: {
          type: "string",
          enum: ["read", "add", "replace", "remove"],
          description: "One change, or 'read'. Omit when using `operations`.",
        },
        content: {
          type: "string",
          description:
            "The entry text, for add and replace. For replace it is the COMPLETE new entry: the matched entry is overwritten.",
        },
        old_text: {
          type: "string",
          description:
            "For replace and remove: a short piece of the existing entry that identifies it uniquely.",
        },
        operations: {
          type: "array",
          description:
            "Several changes applied together and checked against the final size — the way to consolidate a full file.",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["add", "replace", "remove"] },
              content: { type: "string" },
              old_text: { type: "string" },
            },
            required: ["action"],
          },
        },
      },
      required: ["target"],
    },
  },
  {
    name: "skill_manage",
    description:
      "The user's skills: step-by-step guides Claude Code loads by itself when a task matches their description. Aim for a few BROAD skills, one per class of work, each a SKILL.md of always-on rules plus a small set of topical support files. When something is worth keeping, take the FIRST step that fits: 1) patch the skill you used in this task; 2) patch an existing skill for the same kind of work (list, then view); 3) put detail that is only needed sometimes in a support file under that skill (write_file with file_path 'references/<topic>.md'; extend an existing file first) and add a one-line pointer in SKILL.md; 4) only if nothing fits, create a skill named for the CLASS of work ('css-motion-effects', not 'rail-travelling-light'). A name that only fits today's task is wrong: one UI effect, component, error or ticket is not a class. Write lessons, not logs: an imperative rule plus one clause of why, attached to its step; no dates, PR numbers or stories; the same lesson twice is one rule; fix a wrong sentence in place. Do not save setup failures, claims that a tool is broken, errors that went away, or one-off tasks. A preference about this kind of task belongs in its skill; facts about one client or project go to .synthra/MEMORY.md (the memory tool) or a project-scope skill, never a global one. Nothing worth keeping is a normal outcome. Who owns a skill decides what you may do: skills Synthra wrote (any change); the user's own skills (patch and support files only, and every change waits for the user's OK); installed and plugin skills (read-only). View before you change anything. By default every change waits for the user's OK in Synthra's Learning tab: tell the user when you save one. Never put secrets in a skill.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "view", "create", "patch", "edit", "write_file", "remove_file", "archive"],
          description:
            "list: every skill, who owns it, and what waits for approval. view: a skill's SKILL.md and its support files, or with file_path one support file (required before any change). patch: replace one exact piece of SKILL.md, or of a support file with file_path (preferred). write_file: a new support file, or a whole new text for one. remove_file: delete a support file. edit: a new description and/or body for a skill Synthra wrote. create: a new skill, only when no skill covers this kind of work. archive: after merging a narrow skill into a broader one, move the narrow one to the archive (needs absorbed_into).",
        },
        scope: {
          type: "string",
          enum: ["project", "global"],
          description:
            "Where the skill lives: 'project' = .claude/skills/ (only true in this repo; shared with the team in git), 'global' = ~/.claude/skills/ (reusable in any project, so nothing about one client in it). Required for create; otherwise it defaults to project, then global.",
        },
        name: {
          type: "string",
          description:
            "The skill. For create: lowercase letters, digits and hyphens, at most 64 characters, named for the class of work, e.g. 'release-checklist'.",
        },
        file_path: {
          type: "string",
          description:
            "view/patch/write_file/remove_file: a support file, relative to the skill's folder: 'references/<topic>.md', 'templates/<name>' or 'scripts/<name>'. Name it by topic. A change to a script always waits for the user's OK.",
        },
        content: {
          type: "string",
          description: "write_file: the file's whole text.",
        },
        absorbed_into: {
          type: "string",
          description:
            "archive: the skill this one was merged into. Create or patch that skill first, so nothing it held is lost.",
        },
        description: {
          type: "string",
          description:
            "create/edit: one line that starts with the trigger: 'Use when <situation>. <what it does>.' At most 1,024 characters.",
        },
        body: {
          type: "string",
          description:
            "create/edit: the Markdown steps (no frontmatter: Synthra writes it). Always-on rules here; detail in support files. A SKILL.md that runs a shell command as it loads (`!`command`` or a ```! block) makes every change to it wait for the user's OK, like a script.",
        },
        old_string: {
          type: "string",
          description: "patch: the exact text to replace, unique in the file.",
        },
        new_string: {
          type: "string",
          description:
            "patch: the replacement. Always send it; an empty string deletes old_string.",
        },
        reason: {
          type: "string",
          description:
            "One sentence on why, shown to the user with the change. Required for create: say which existing skills you checked and why none of them fits.",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "skill_updates",
    description:
      "Skills installed with `npx skills` whose update is stuck: removed from their repo, moved inside it, or changed here by the user. Use it when the user asks to fix stuck skill updates. action list: the facts about each stuck skill and the steps to fix them. Follow those steps: show one plan and wait for the user's OK before any command. action keep: the user keeps their copy of a skill its repo removed; Synthra then stops marking it. action missing: the skills and plugins a restored Synthra backup lists that this machine doesn't have, with the steps to install them; use it when the user asks to install what their backup is missing.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "keep", "missing"],
          description:
            "list: the stuck skills (all, or the ones in `names`) with the steps. keep: mark `name` as kept. missing: what the restored backup lists and this machine lacks, with the steps.",
        },
        names: {
          type: "array",
          items: { type: "string" },
          description:
            "list: only these skills. A named skill with a normal update waiting is also checked for changes the user made to it here.",
        },
        name: { type: "string", description: "keep: the skill." },
      },
      required: ["action"],
    },
  },
  {
    name: "context_recall",
    annotations: READ_ONLY,
    description:
      "Read previously-stored decisions/tasks/facts from the project's branch-aware context store. Defaults to the current branch.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["decision", "task", "next", "fact", "blocker"],
          description: "Filter to a single kind.",
        },
        branch: { type: "string", description: "Override which branch to read from." },
        limit: { type: "number", description: "Return only the most recent N entries." },
      },
    },
  },
  {
    name: "recent_activity",
    annotations: READ_ONLY,
    description:
      "What has the human been doing in the editor recently — file saves, branch switches, and uncommitted-diff changes. Use this to check whether the static context pack may be stale (e.g. before answering a question about a file that was just edited).",
    inputSchema: {
      type: "object",
      properties: {
        since_ms: {
          type: "number",
          description:
            "Epoch milliseconds. Only return events newer than this. Defaults to the last 60 minutes.",
        },
        limit: { type: "number", description: "Cap on returned events." },
      },
    },
  },
  {
    name: "count_tokens",
    annotations: READ_ONLY,
    description:
      "Estimate token count for a piece of text using a char/4 approximation. Accurate within ~10% for English + code. Useful for budgeting prompt content before sending.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The text to estimate tokens for." },
      },
      required: ["text"],
    },
  },
  {
    name: "blast_radius",
    annotations: READ_ONLY,
    description:
      "See what could break before an edit. A bare file target returns all files that depend on it transitively via imports, tests, and call edges. A 'file::symbol' target returns the exact caller SYMBOLS that transitively call it (name → file:line) plus the test files guarding the impact — the precise rename-safety view. Call edges are name-resolved (precise within a file, unique-name across files).",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "File path (file-level dependents) or 'file::symbol' (caller symbols).",
        },
        depth: { type: "number", description: "Max hops to traverse. Default 3." },
      },
      required: ["target"],
    },
  },
  {
    name: "dead_code",
    annotations: READ_ONLY,
    description:
      "Return files in the project that no other file imports and no test file references — strong candidates for unused/orphaned code. File-level granularity; symbol-level dead code (unused exports, on top of the call graph) is a planned follow-up. Common entry-point patterns (main, index, app, CLI, bin/) are excluded heuristically.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Cap on returned files. Default 50." },
      },
    },
  },
  {
    name: "find_symbol",
    annotations: READ_ONLY,
    description:
      "Find existing symbols by name BEFORE writing a new one — reuse beats re-implementing. Returns exact-name definitions (signatures + graph_read targets) or, if none, similarly-named symbols. No match means none in the map: ignored folders, very large files and some languages are not in it.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Symbol name (or near-name) to look for." },
      },
      required: ["name"],
    },
  },
  {
    name: "duplicate_symbols",
    annotations: READ_ONLY,
    description:
      "List symbol names defined in more than one file (functions/classes/types; methods excluded) — consolidation candidates for review. Advisory: duplicates may be intentional.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", description: "Cap on returned names. Default 30." },
      },
    },
  },
  {
    name: "call_path",
    annotations: READ_ONLY,
    description:
      "Trace how one symbol reaches another through the call graph — the shortest chain of calls from 'from' to 'to'. Use to understand control flow ('how does this handler end up hitting the DB layer?'). Each of 'from'/'to' is a 'file::symbol' target or a bare symbol name when unique.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Starting symbol ('file::symbol' or unique name)." },
        to: { type: "string", description: "Target symbol ('file::symbol' or unique name)." },
        depth: { type: "number", description: "Max call hops to search. Default 6." },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "route_task",
    annotations: READ_ONLY,
    description:
      "Ask Synthra which installed subagent/skill best fits a task, and which model to run it on. Scores the task against every installed agent and skill (plus the project's language fingerprint). Use BEFORE starting a multi-step implementation task: plan on the primary model, then delegate execution to the recommended agent on a cheaper model, such as sonnet.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "The task to route, in a sentence." },
      },
      required: ["task"],
    },
  },
] as const;

async function callTool(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: ServerContext,
) {
  switch (name) {
    case "graph_continue":
      return graphContinue(args, ctx);
    case "graph_read":
      return graphRead(args, ctx);
    case "graph_register_edit":
      return graphRegisterEdit(args, ctx);
    case "context_remember":
      return contextRemember(args, ctx);
    case "context_recall":
      return contextRecall(args, ctx);
    case "memory":
      return memoryTool(args, ctx);
    case "skill_manage":
      return skillManage(args, ctx);
    case "skill_updates":
      return skillUpdates(args, ctx);
    case "recent_activity":
      return recentActivity(args, ctx);
    case "count_tokens":
      return countTokens(args);
    case "blast_radius":
      return blastRadius(args, ctx);
    case "dead_code":
      return deadCode(args, ctx);
    case "find_symbol":
      return findSymbol(args, ctx);
    case "duplicate_symbols":
      return duplicateSymbols(args, ctx);
    case "call_path":
      return callPath(args, ctx);
    case "route_task":
      return routeTask(args, ctx);
    default:
      return errorContent(`Unknown tool: ${name}`);
  }
}

function countTokens(args: Record<string, unknown> | undefined) {
  const text = typeof args?.text === "string" ? args.text : "";
  if (!text) return errorContent("count_tokens: 'text' (string) is required");
  const tokens = Math.ceil(text.length / 4);
  return textContent(JSON.stringify({ tokens, method: "chars/4 estimate", chars: text.length }));
}

function blastRadius(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const targetRaw = typeof args?.target === "string" ? args.target.trim() : "";
  const maxDepth = typeof args?.depth === "number" && args.depth > 0 ? Math.floor(args.depth) : 3;
  if (!targetRaw) return errorContent("blast_radius: 'target' (string) is required");

  // A `file::symbol` target → precise caller-symbol impact (for renames). A bare
  // file → the file-level dependent view below (unchanged).
  if (targetRaw.includes("::")) return blastRadiusSymbol(targetRaw, maxDepth, ctx);

  const filePath = targetRaw;
  const root = ctx.graph.nodes.find((n): n is FileNode => n.kind === "file" && n.path === filePath);
  if (!root) return errorContent(`blast_radius: file not in graph: ${filePath}`);

  // Index reverse edges (to → [{from, kind}]) once per call. `calls` edges are
  // symbol→symbol, so project them to file level (a caller's file depends on the
  // callee's file), skipping intra-file calls.
  const fileIdBySymbol = new Map<string, string>();
  for (const n of ctx.graph.nodes) {
    if (n.kind === "symbol") fileIdBySymbol.set(n.id, `file:${n.file}`);
  }
  const incoming = new Map<string, Array<{ from: string; kind: string }>>();
  const addIncoming = (to: string, from: string, kind: string): void => {
    const list = incoming.get(to) ?? [];
    list.push({ from, kind });
    incoming.set(to, list);
  };
  for (const e of ctx.graph.edges) {
    if (e.kind === "imports" || e.kind === "tests") {
      addIncoming(e.to, e.from, e.kind);
    } else if (e.kind === "calls") {
      const fromFile = fileIdBySymbol.get(e.from);
      const toFile = fileIdBySymbol.get(e.to);
      if (fromFile && toFile && fromFile !== toFile) addIncoming(toFile, fromFile, "calls");
    }
  }

  interface Hit {
    path: string;
    depth: number;
    via: string;
  }

  const visited = new Set<string>([root.id]);
  const hits: Hit[] = [];
  const pathById = new Map<string, string>();
  for (const n of ctx.graph.nodes) if (n.kind === "file") pathById.set(n.id, n.path);

  let frontier = [root.id];
  for (let d = 1; d <= maxDepth; d++) {
    const next: string[] = [];
    for (const cur of frontier) {
      const callers = incoming.get(cur) ?? [];
      for (const c of callers) {
        if (visited.has(c.from)) continue;
        visited.add(c.from);
        next.push(c.from);
        const path = pathById.get(c.from) ?? c.from;
        hits.push({ path, depth: d, via: c.kind });
      }
    }
    frontier = next;
    if (next.length === 0) break;
  }

  if (hits.length === 0) {
    return textContent(`# Blast radius for ${filePath}\n\n_(no dependents — file is isolated)_`);
  }

  hits.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
  const lines = [`# Blast radius for ${filePath}  (depth ≤ ${maxDepth})`, ""];
  lines.push(`${hits.length} dependent file(s):`);
  for (const h of hits) {
    lines.push(`- **depth ${h.depth}** \`${h.path}\` _(via ${h.via})_`);
  }
  return textContent(lines.join("\n"));
}

// Symbol-level blast radius: which symbols transitively CALL the target symbol.
// This is the rename-safety view — exact caller symbols + locations, not the
// file-level rollup. (`graph_read`'s "Used by (N)" footer covers the cheap
// always-on direct-caller case; this is the complete, transitive, on-demand one.)
function blastRadiusSymbol(targetRaw: string, maxDepth: number, ctx: ServerContext) {
  const [rawFile, rawSym] = targetRaw.split("::", 2);
  const filePath = (rawFile ?? "").trim();
  const symName = (rawSym ?? "").trim();
  if (!symName) return errorContent("blast_radius: 'file::symbol' target needs a symbol name");

  const resolved = resolveFileTarget(ctx.graph, filePath);
  if ("ambiguous" in resolved) {
    const shown = resolved.ambiguous.slice(0, 5).join(", ");
    return errorContent(
      `blast_radius: '${filePath}' matches multiple files (${shown}). Pass a longer path.`,
    );
  }
  if ("none" in resolved) return errorContent(`blast_radius: file not in graph: ${filePath}`);
  const fileNode = resolved.node;

  const symbol = ctx.graph.nodes.find(
    (n): n is SymbolNode => n.kind === "symbol" && n.file === fileNode.path && n.name === symName,
  );
  if (!symbol)
    return errorContent(`blast_radius: symbol '${symName}' not found in ${fileNode.path}`);

  // Reverse call map (callee-id → caller-ids) + symbol lookup, built once.
  const callersBySym = new Map<string, string[]>();
  for (const e of ctx.graph.edges) {
    if (e.kind !== "calls" || e.from === e.to) continue;
    const list = callersBySym.get(e.to) ?? [];
    list.push(e.from);
    callersBySym.set(e.to, list);
  }
  const symById = new Map<string, SymbolNode>();
  for (const n of ctx.graph.nodes) if (n.kind === "symbol") symById.set(n.id, n);

  interface Hit {
    name: string;
    file: string;
    line: number;
    depth: number;
  }
  const visited = new Set<string>([symbol.id]);
  const hits: Hit[] = [];
  let frontier = [symbol.id];
  for (let d = 1; d <= maxDepth; d++) {
    const next: string[] = [];
    for (const cur of frontier) {
      for (const fromId of callersBySym.get(cur) ?? []) {
        if (visited.has(fromId)) continue;
        visited.add(fromId);
        next.push(fromId);
        const s = symById.get(fromId);
        if (s) hits.push({ name: s.name, file: s.file, line: s.start_line, depth: d });
      }
    }
    frontier = next;
    if (next.length === 0) break;
  }

  const header = `# Blast radius for ${fileNode.path}::${symbol.name}  (callers, depth ≤ ${maxDepth})`;
  if (hits.length === 0) {
    const tline = testsCoveringLine(ctx.graph, [fileNode.path]);
    return textContent(
      `${header}\n\n_(no callers — safe to rename)_${tline ? `\n\n${tline}` : ""}`,
    );
  }
  hits.sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file) || a.line - b.line);
  const lines = [header, "", `${hits.length} caller symbol(s):`];
  for (const h of hits) lines.push(`- **depth ${h.depth}** \`${h.name}\` → ${h.file}:${h.line}`);
  const tline = testsCoveringLine(ctx.graph, [fileNode.path, ...hits.map((h) => h.file)]);
  if (tline) {
    lines.push("");
    lines.push(tline);
  }
  return textContent(lines.join("\n"));
}

// One-line summary of the test files covering a set of source files (deduped).
// Reused by the symbol-level blast radius to show which tests guard a rename.
function testsCoveringLine(graph: GraphSchema, filePaths: string[]): string {
  const fileByPath = new Map<string, FileNode>();
  for (const n of graph.nodes) if (n.kind === "file") fileByPath.set(n.path, n);
  const seen = new Set<string>();
  const tests: string[] = [];
  for (const p of new Set(filePaths)) {
    const fn = fileByPath.get(p);
    if (!fn) continue;
    for (const t of findTestsForFile(graph, fn)) {
      if (!seen.has(t.path)) {
        seen.add(t.path);
        tests.push(t.path);
      }
    }
  }
  if (tests.length === 0) return "";
  const shown = tests.slice(0, TESTS_MAX_FILES);
  const omitted = tests.length - shown.length;
  return `Tests covering the impact: ${shown.join(" · ")}${omitted > 0 ? ` …+${omitted} more` : ""}`;
}

// route_task — the Dispatcher's on-demand form: which installed agent/skill
// fits this task, on which model. Thin wiring over the pure scorer in
// route-match.ts (the UserPromptSubmit hint shares it via /route).
async function routeTask(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const task = typeof args?.task === "string" ? args.task.trim() : "";
  if (!task) return errorContent("route_task: 'task' (string) is required");
  try {
    const arsenal = await computeArsenal(ctx.paths.projectRoot);
    const match = scoreArsenal(task, arsenal, graphExtCounts(ctx), loadConfig().routeMinScore);
    return textContent(renderRouteReport(task, match));
  } catch (err) {
    return errorContent(`route_task: arsenal scan failed — ${(err as Error).message}`);
  }
}

// Resolve a call_path argument to a single symbol: "file::symbol", or a bare
// name when it's unique repo-wide. Returns null on miss/ambiguity.
function resolveSymbolArg(ctx: ServerContext, arg: string): SymbolNode | null {
  const a = arg.trim();
  if (a.includes("::")) {
    const [rawFile, rawSym] = a.split("::", 2);
    const resolved = resolveFileTarget(ctx.graph, (rawFile ?? "").trim());
    if (!("node" in resolved)) return null;
    const name = (rawSym ?? "").trim();
    return (
      ctx.graph.nodes.find(
        (n): n is SymbolNode =>
          n.kind === "symbol" && n.file === resolved.node.path && n.name === name,
      ) ?? null
    );
  }
  const matches = ctx.graph.nodes.filter(
    (n): n is SymbolNode => n.kind === "symbol" && n.name === a,
  );
  return matches.length === 1 ? (matches[0] as SymbolNode) : null;
}

// call_path — forward BFS over `calls` edges from `from` to `to`, reporting the
// shortest call chain. The forward dual of blast_radius (which walks callers).
function callPath(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const fromArg = typeof args?.from === "string" ? args.from : "";
  const toArg = typeof args?.to === "string" ? args.to : "";
  const maxDepth = typeof args?.depth === "number" && args.depth > 0 ? Math.floor(args.depth) : 6;
  if (!fromArg.trim() || !toArg.trim()) {
    return errorContent("call_path: 'from' and 'to' (strings) are required");
  }

  const from = resolveSymbolArg(ctx, fromArg);
  if (!from) {
    return errorContent(
      `call_path: could not resolve 'from': ${fromArg} (use file::symbol if the name is ambiguous)`,
    );
  }
  const to = resolveSymbolArg(ctx, toArg);
  if (!to) {
    return errorContent(
      `call_path: could not resolve 'to': ${toArg} (use file::symbol if the name is ambiguous)`,
    );
  }
  if (from.id === to.id) {
    return textContent(`# call_path\n\n\`${from.name}\` and \`${to.name}\` are the same symbol.`);
  }

  const calleesBy = new Map<string, string[]>();
  for (const e of ctx.graph.edges) {
    if (e.kind !== "calls" || e.from === e.to) continue;
    (calleesBy.get(e.from) ?? calleesBy.set(e.from, []).get(e.from)!).push(e.to);
  }
  const symById = new Map<string, SymbolNode>();
  for (const n of ctx.graph.nodes) if (n.kind === "symbol") symById.set(n.id, n);

  const prevOf = new Map<string, string>();
  const visited = new Set<string>([from.id]);
  let frontier = [from.id];
  let found = false;
  for (let d = 0; d < maxDepth && !found && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const cur of frontier) {
      for (const nb of calleesBy.get(cur) ?? []) {
        if (visited.has(nb)) continue;
        visited.add(nb);
        prevOf.set(nb, cur);
        if (nb === to.id) {
          found = true;
          break;
        }
        next.push(nb);
      }
      if (found) break;
    }
    frontier = next;
  }

  if (!found) {
    return textContent(
      `# call_path: ${from.name} → ${to.name}\n\n_(no call path found within depth ${maxDepth})_`,
    );
  }

  const chain: string[] = [];
  let cur: string | undefined = to.id;
  while (cur !== undefined) {
    chain.unshift(cur);
    if (cur === from.id) break;
    cur = prevOf.get(cur);
  }
  const syms = chain.map((id) => symById.get(id)).filter((s): s is SymbolNode => !!s);
  const hops = syms.length - 1;
  const rendered = syms.map((s) => `\`${s.name}\` (${s.file}:${s.start_line})`).join("\n  → ");
  return textContent(
    `# call_path: ${from.name} → ${to.name}  (${hops} hop${hops === 1 ? "" : "s"})\n\n${rendered}`,
  );
}

const LIKELY_ENTRY_PATTERNS = [
  /(?:^|\/)main\.[a-z0-9_]+$/i,
  /(?:^|\/)index\.[a-z0-9_]+$/i,
  /(?:^|\/)app\.[a-z0-9_]+$/i,
  /(?:^|\/)entry\.[a-z0-9_]+$/i,
  /(?:^|\/)cli[/.]/i,
  /(?:^|\/)bin[/.]/i,
  /(?:^|\/)server\.[a-z0-9_]+$/i,
  /\.test\.[a-z0-9_]+$/i,
  /\.spec\.[a-z0-9_]+$/i,
  /(?:^|\/)tests?\//i,
  /(?:^|\/)__tests__\//i,
  /(?:^|\/)__init__\.py$/i,
];

function isLikelyEntry(path: string): boolean {
  return LIKELY_ENTRY_PATTERNS.some((re) => re.test(path));
}

function deadCode(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const limit = typeof args?.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 50;

  const hasIncoming = new Set<string>();
  for (const e of ctx.graph.edges) {
    if (e.kind === "imports" || e.kind === "tests") hasIncoming.add(e.to);
  }

  const candidates = ctx.graph.nodes
    .filter((n): n is FileNode => n.kind === "file")
    .filter((f) => !hasIncoming.has(f.id))
    .filter((f) => !isLikelyEntry(f.path));

  if (candidates.length === 0) {
    return textContent(
      `# Dead code\n\n_(no file is unreferenced — every file is either imported by another, has a linked test, or matches an entry-point pattern)_`,
    );
  }

  candidates.sort((a, b) => a.path.localeCompare(b.path));
  const shown = candidates.slice(0, limit);
  const lines = [`# Dead code candidates  (file-level, v0.1)`, ""];
  lines.push(
    `${shown.length} of ${candidates.length} unreferenced file(s) — no other file imports them and no test links them:`,
  );
  lines.push("");
  for (const f of shown) {
    lines.push(`- \`${f.path}\``);
  }
  lines.push("");
  lines.push(
    `_caveat:_ this is file-level only. Symbol-level dead code (unused exports), built on the now-populated call graph, is a planned follow-up.`,
  );
  return textContent(lines.join("\n"));
}

const FIND_MAX = 12;
const FIND_SIG_MAX = 140;

function symbolEntry(s: SymbolNode): string {
  const sig = s.signature.trim().slice(0, FIND_SIG_MAX);
  return `• ${sig}   → mcp__synthra__graph_read("${s.file}::${s.name}")  [${s.symbol_kind}, L${s.start_line}]`;
}

const byFileLine = (a: SymbolNode, b: SymbolNode): number =>
  a.file === b.file ? a.start_line - b.start_line : a.file < b.file ? -1 : 1;

// find_symbol — reuse-first discovery. Exact name matches win; otherwise fall
// back to substring/token-overlap so a near-name still surfaces an existing impl
// to reuse instead of writing a duplicate. "No match" speaks for the map only, so
// the answer says what the map leaves out (v0.54; it used to say "safe to create").
function findSymbol(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const name = typeof args?.name === "string" ? args.name.trim() : "";
  if (!name) return errorContent("find_symbol: 'name' (string) is required");

  const symbols = ctx.graph.nodes.filter((n): n is SymbolNode => n.kind === "symbol");
  const lower = name.toLowerCase();

  const exact = symbols.filter((s) => s.name === name);
  const exactHits =
    exact.length > 0 ? exact : symbols.filter((s) => s.name.toLowerCase() === lower);

  if (exactHits.length > 0) {
    const sorted = exactHits.slice().sort(byFileLine);
    const shown = sorted.slice(0, FIND_MAX);
    const omitted = sorted.length - shown.length;
    const lines = [
      `# find_symbol: "${name}"`,
      "",
      `Exact matches (${sorted.length}) — reuse one of these instead of writing a new one:`,
      ...shown.map(symbolEntry),
    ];
    if (omitted > 0) lines.push(`…+${omitted} more`);
    return textContent(lines.join("\n"));
  }

  const tokens = new Set(tokenizeQuery(name));
  const scored = symbols
    .map((s) => {
      const n = s.name.toLowerCase();
      let score = 0;
      if (n.includes(lower) || lower.includes(n)) score += 2;
      for (const t of tokens) if (n.includes(t)) score += 1;
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || byFileLine(a.s, b.s));

  if (scored.length === 0) {
    return textContent(
      `# find_symbol: "${name}"\n\nNo symbol matching "${name}" in Synthra's map. The map leaves out ignored folders, very large files and languages it can't read symbols from. If it could be in one of those, search there once; if not, create it.`,
    );
  }
  const shown = scored.slice(0, FIND_MAX);
  const omitted = scored.length - shown.length;
  const lines = [
    `# find_symbol: "${name}"`,
    "",
    `No exact match. Similar names (${scored.length}) — reuse or extend one before writing new:`,
    ...shown.map((x) => symbolEntry(x.s)),
  ];
  if (omitted > 0) lines.push(`…+${omitted} more`);
  return textContent(lines.join("\n"));
}

// Symbol kinds worth flagging as cross-file duplicates. Methods are excluded —
// the same method name across different classes is normal, not redundancy.
const DUP_INCLUDE = new Set([
  "function",
  "class",
  "interface",
  "type",
  "enum",
  "const",
  "component",
]);

// duplicate_symbols — advisory consolidation candidates: names defined in ≥2
// distinct files. The only over-engineering check the current graph supports
// cleanly (name lookup); never a "delete this" verdict.
function duplicateSymbols(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const limit = typeof args?.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 30;

  const defsByName = new Map<string, Array<{ file: string; line: number }>>();
  const filesByName = new Map<string, Set<string>>();
  for (const n of ctx.graph.nodes) {
    if (n.kind !== "symbol" || !DUP_INCLUDE.has(n.symbol_kind)) continue;
    (defsByName.get(n.name) ?? defsByName.set(n.name, []).get(n.name)!).push({
      file: n.file,
      line: n.start_line,
    });
    (filesByName.get(n.name) ?? filesByName.set(n.name, new Set()).get(n.name)!).add(n.file);
  }

  const dups = [...defsByName.entries()]
    .filter(([name]) => (filesByName.get(name)?.size ?? 0) >= 2)
    .map(([name, defs]) => ({
      name,
      defs: defs
        .slice()
        .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1)),
    }))
    .sort((a, b) => b.defs.length - a.defs.length || a.name.localeCompare(b.name));

  if (dups.length === 0) {
    return textContent(
      "# Duplicate symbols\n\n_(no top-level symbol name is defined in more than one file)_",
    );
  }

  const shown = dups.slice(0, limit);
  const lines = [
    "# Duplicate symbols  (consolidation candidates)",
    "",
    `${shown.length} of ${dups.length} name(s) defined in multiple files (functions/classes/types; methods excluded):`,
    "",
  ];
  for (const d of shown) {
    lines.push(
      `- \`${d.name}\` (${d.defs.length}): ${d.defs.map((x) => `${x.file}:${x.line}`).join(" · ")}`,
    );
  }
  lines.push("");
  lines.push(
    "_advisory: the same name in multiple files may be intentional — verify before consolidating._",
  );
  return textContent(lines.join("\n"));
}

async function graphContinue(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const query = typeof args?.query === "string" ? args.query : "";
  if (!query) return errorContent("graph_continue: 'query' (string) is required");

  // Session-aware routing (#14): seed retrieval with files the session has
  // touched — the human's recent saves + edits the AI registered via
  // graph_register_edit — so the ranker boosts them. Mirrors the /pack route.
  // One generation for the whole pack — retrieve and pack must agree on which
  // graph they're describing, and auto-reindex can swap ctx.graph mid-await.
  const graph = ctx.graph;
  const retrieval = await retrieve(graph, query, {
    recentlyEditedPaths: ctx.activity.recentFilePaths(15 * 60 * 1000),
    sessionKnownPaths: getRegisteredEdits(),
    usageScores: ctx.learn?.effectiveScores(),
  });
  const packed = await pack(retrieval.files, {
    query,
    graph,
    // Honor the configured pack budget. Omitting this silently fell through to
    // the packer's own hardcoded default, so SYN_PACK_BUDGET_TOKENS (and the
    // SYN_HARD_MAX_READ_CHARS it replaces) had no effect on graph_continue —
    // invisible because both constants happened to be 4000.
    budgetTokens: loadConfig().packBudgetTokens,
  });

  // Log the query (no file, weight 0) as query→outcome fuel for a future
  // mechanism — never count retrieval.files, which would feed ranking its own
  // output and cause popularity runaway.
  await logAccess(ctx, { ts: nowIso(), path: "", source: "continue", query });

  const header =
    `Confidence: ${retrieval.confidence}\n` +
    `Files: ${retrieval.files.map((f) => f.path).join(", ") || "(none)"}\n` +
    `Reason: ${retrieval.reason}\n`;

  // Recall half of the second brain: fold the top query-relevant remembered
  // entries into the pack header (a couple of lines, no pack-budget impact),
  // so stored decisions/gotchas resurface exactly when their topic comes up.
  const remembered = matchRememberedFacts(query, retrieval.files, await safeRecallAll(ctx), ctx);

  // The pack body already starts with a header — keep them concatenated.
  return textContent(`${header}${remembered}\n${packed.text}`);
}

/** Score context entries against a query (token overlap on content+tags) and
 *  the retrieved files (file/anchor overlap); render the top matches as
 *  `Remembered:` header lines. Returns "" when nothing scores. */
function matchRememberedFacts(
  query: string,
  retrievedFiles: FileNode[],
  entries: ContextEntry[],
  ctx: ServerContext,
): string {
  if (entries.length === 0) return "";
  const qTokens = new Set(tokenizeQuery(query));
  const retrievedPaths = new Set(retrievedFiles.map((f) => f.path));

  const scored = entries
    .map((e) => {
      let score = 0;
      for (const t of tokenizeQuery(`${e.content} ${e.tags.join(" ")}`)) {
        if (qTokens.has(t)) score += 1;
      }
      if (
        e.files.some((f) => retrievedPaths.has(f)) ||
        e.anchors?.some((a) => retrievedPaths.has(a.path))
      ) {
        score += 2;
      }
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, PACK_FACTS_MAX);

  if (scored.length === 0) return "";
  // factLine renders "- [kind] …" — reuse it, swapping the list dash for the label.
  return `${scored.map((x) => `Remembered: ${factLine(x.e, ctx.graph).slice(2)}`).join("\n")}\n`;
}

// Resolve a graph_read target's file part to a FileNode. Exact path wins; on a
// miss, fall back to a unique path-suffix match so a shortened target like
// "appsettings.json" finds "api/.../appsettings.json". Only serves the fallback
// when EXACTLY one file matches — multiple matches are reported as ambiguous
// rather than guessing. (#11)
export type FileTargetResult = { node: FileNode } | { ambiguous: string[] } | { none: true };

/**
 * A path the way the graph writes it: "/" between folders, relative to the
 * project root, no leading "./". Claude on Windows often passes "src\a.ts" or
 * the full "C:\...\src\a.ts", and before v0.49 both were "not in the graph".
 */
export function graphPathOf(root: string, raw: string): string {
  let p = raw.trim().replace(/\\/g, "/");
  const fold = (s: string) => (process.platform === "linux" ? s : s.toLowerCase());
  for (const r of new Set([root, resolve(root)])) {
    const base = r.replace(/\\/g, "/").replace(/\/+$/, "");
    if (base && fold(p).startsWith(`${fold(base)}/`)) {
      p = p.slice(base.length + 1);
      break;
    }
  }
  while (p.startsWith("./")) p = p.slice(2);
  return p;
}

export function resolveFileTarget(graph: GraphSchema, rawPath: string): FileTargetResult {
  const filePath = graphPathOf(graph.root, rawPath);
  const files = graph.nodes.filter((n): n is FileNode => n.kind === "file");
  const exact = files.find((n) => n.path === filePath);
  if (exact) return { node: exact };

  const suffix = "/" + filePath;
  const matches = files.filter((n) => n.path.endsWith(suffix));
  if (matches.length === 1) return { node: matches[0]! };
  if (matches.length > 1) return { ambiguous: matches.map((n) => n.path) };
  return { none: true };
}

const DEPS_SIG_MAX = 140;
const DEPS_MAX_CALLEES = 10;
const DEPS_MAX_CALLERS = 12;
const TESTS_MAX_FILES = 6;

/**
 * Dependency surface for a symbol, rendered as a point-of-use footer for
 * graph_read: the symbols it CALLS (with full signatures + graph_read targets —
 * so the agent edits against real signatures instead of guessing or re-reading
 * the callee files) and the symbols that CALL it (names only — cheap "a change
 * here affects these" awareness). Built from the v0.3.0 symbol→symbol `calls`
 * edges. Returns "" when the symbol has no call edges (leaf — keep reads lean).
 */
export function buildDepsFooter(
  symbol: SymbolNode,
  graph: GraphSchema,
  maxChars = loadConfig().readDepsMaxChars,
): string {
  const symById = new Map<string, SymbolNode>();
  for (const n of graph.nodes) if (n.kind === "symbol") symById.set(n.id, n);

  const calleeIds: string[] = [];
  const callerIds: string[] = [];
  const seenCallee = new Set<string>();
  const seenCaller = new Set<string>();
  for (const e of graph.edges) {
    if (e.kind !== "calls") continue;
    if (e.from === symbol.id && e.to !== symbol.id && !seenCallee.has(e.to)) {
      seenCallee.add(e.to);
      calleeIds.push(e.to);
    } else if (e.to === symbol.id && e.from !== symbol.id && !seenCaller.has(e.from)) {
      seenCaller.add(e.from);
      callerIds.push(e.from);
    }
  }

  const resolve = (ids: string[]): SymbolNode[] =>
    ids.map((id) => symById.get(id)).filter((n): n is SymbolNode => !!n);
  const callees = resolve(calleeIds).sort((a, b) =>
    a.file === b.file ? a.start_line - b.start_line : a.file < b.file ? -1 : 1,
  );
  const callers = resolve(callerIds);

  if (callees.length === 0 && callers.length === 0) return "";

  const lines: string[] = [];
  let used = 0;

  if (callees.length > 0) {
    const head = "Depends on (signatures — don't guess these):";
    lines.push(head);
    used += head.length + 1;
    let shown = 0;
    for (const c of callees.slice(0, DEPS_MAX_CALLEES)) {
      const sig = c.signature.trim().slice(0, DEPS_SIG_MAX);
      const entry = `• ${sig}   → mcp__synthra__graph_read("${c.file}::${c.name}")`;
      if (used + entry.length + 1 > maxChars) break;
      lines.push(entry);
      used += entry.length + 1;
      shown += 1;
    }
    const omitted = callees.length - shown;
    if (omitted > 0) lines.push(`…+${omitted} more`);
  }

  if (callers.length > 0) {
    const sep = lines.length > 0 ? 1 : 0;
    const head = `Used by (${callers.length}): `;
    const shown: string[] = [];
    let cUsed = used + sep + head.length;
    for (const c of callers.slice(0, DEPS_MAX_CALLERS)) {
      const part = `${c.name} → ${c.file}`;
      const join = shown.length > 0 ? 3 : 0; // " · "
      if (cUsed + join + part.length > maxChars) break;
      shown.push(part);
      cUsed += join + part.length;
    }
    if (lines.length > 0) lines.push("");
    if (shown.length > 0) {
      const omitted = callers.length - shown.length;
      lines.push(head + shown.join(" · ") + (omitted > 0 ? ` …+${omitted} more` : ""));
    } else {
      lines.push(`Used by (${callers.length} callers)`);
    }
  }

  return lines.join("\n");
}

/**
 * Test-coverage footer for graph_read: which test files cover this symbol's file
 * (file-level `tests` edges — foo.test.ts → foo.ts). Lets the agent run the
 * right test after an edit instead of guessing or running the whole suite.
 * Returns a one-line "none linked" nudge for ordinary source files, and "" for
 * symbols that live in a test/entry file (no nudge there).
 */
export function buildTestsFooter(symbol: SymbolNode, graph: GraphSchema): string {
  const fileNode = graph.nodes.find(
    (n): n is FileNode => n.kind === "file" && n.path === symbol.file,
  );
  if (!fileNode) return "";
  const tests = findTestsForFile(graph, fileNode);
  if (tests.length > 0) {
    const shown = tests.slice(0, TESTS_MAX_FILES).map((t) => t.path);
    const omitted = tests.length - shown.length;
    const more = omitted > 0 ? ` …+${omitted} more` : "";
    return `Tests (file-level): ${shown.join(" · ")}${more}  — run after editing`;
  }
  // No linked tests — nudge only for ordinary source files (entry/test files excluded).
  if (isLikelyEntry(symbol.file)) return "";
  return "Tests: none linked to this file.";
}

const FACTS_MAX = 3;
const FACTS_CONTENT_MAX = 160;
const PACK_FACTS_MAX = 2;

/** Which anchored files changed since this entry was stored. Empty = fresh or
 *  unanchored (old entries without anchors are never flagged). Exported for tests. */
export function staleAnchorPaths(entry: ContextEntry, graph: GraphSchema): string[] {
  if (!entry.anchors || entry.anchors.length === 0) return [];
  const hashByPath = new Map<string, string>();
  for (const n of graph.nodes) if (n.kind === "file") hashByPath.set(n.path, n.file_hash);
  return entry.anchors.filter((a) => hashByPath.get(a.path) !== a.hash).map((a) => a.path);
}

function factLine(entry: ContextEntry, graph: GraphSchema): string {
  const content =
    entry.content.length > FACTS_CONTENT_MAX
      ? `${entry.content.slice(0, FACTS_CONTENT_MAX - 1)}…`
      : entry.content;
  const date = entry.date ? ` (${entry.date.slice(0, 10)})` : "";
  const stale = staleAnchorPaths(entry, graph);
  const staleNote = stale.length ? `  ⚠ possibly stale — ${stale[0]} changed since stored` : "";
  return `- [${entry.type}] ${content}${date}${staleNote}`;
}

function entryLinksFile(entry: ContextEntry, filePath: string, root: string): boolean {
  if (entry.anchors?.some((a) => a.path === filePath)) return true;
  // files[] holds caller-supplied paths — accept exact or suffix matches, the
  // same leniency resolveFileTarget gives graph_read targets.
  return entry.files.some((raw) => {
    const f = graphPathOf(root, raw);
    return f === filePath || filePath.endsWith(`/${f}`);
  });
}

/**
 * Remembered-knowledge footer for graph_read: the context-store entries linked
 * to this file (via `files`/anchors), newest first, each flagged when its
 * anchored content has changed since capture. This is the recall half of the
 * second brain — 152 remembers : 1 recall said the store was write-only.
 */
export function buildFactsFooter(
  filePath: string,
  entries: ContextEntry[],
  graph: GraphSchema,
): string {
  const linked = entries.filter((e) => entryLinksFile(e, filePath, graph.root));
  if (linked.length === 0) return "";
  const newestFirst = linked.slice().reverse(); // store is append-ordered
  const shown = newestFirst.slice(0, FACTS_MAX);
  const omitted = newestFirst.length - shown.length;
  const lines = ["📌 Remembered for this file:", ...shown.map((e) => factLine(e, graph))];
  if (omitted > 0) lines.push(`…+${omitted} more — mcp__synthra__context_recall()`);
  return lines.join("\n");
}

/** Best-effort read of the branch's context entries — the memory layer must
 *  never break a graph read/pack. */
async function safeRecallAll(ctx: ServerContext): Promise<ContextEntry[]> {
  try {
    return (await recallEntries(ctx.paths, {})).entries;
  } catch {
    return [];
  }
}

async function graphRead(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const target = typeof args?.target === "string" ? args.target : "";
  if (!target) return errorContent("graph_read: 'target' (string) is required");

  const [rawFile, symbolName] = target.includes("::") ? target.split("::", 2) : [target, undefined];
  const filePath = (rawFile ?? "").trim();

  // Pin one graph generation for the whole handler. Auto-reindex swaps
  // ctx.graph on any source edit, and this function awaits twice — so reading
  // it again below could pair THIS file's cached content with line numbers from
  // a graph rescanned after the edit, slicing out the wrong lines with no error.
  const graph = ctx.graph;

  const resolved = resolveFileTarget(graph, filePath);
  if ("ambiguous" in resolved) {
    const shown = resolved.ambiguous.slice(0, 5).join(", ");
    const more = resolved.ambiguous.length > 5 ? ", …" : "";
    return errorContent(
      `graph_read: '${filePath}' matches multiple files (${shown}${more}). Pass a longer path.`,
    );
  }
  if ("none" in resolved) {
    return errorContent(`graph_read: file not found in graph: ${filePath}`);
  }
  const fileNode = resolved.node;

  // The AI deliberately pulled this file — the strongest "this matters" signal
  // short of an edit. Feed it to the learning layer.
  await logAccess(ctx, { ts: nowIso(), path: fileNode.path, source: "read" });

  const facts = buildFactsFooter(fileNode.path, await safeRecallAll(ctx), graph);
  const factsBlock = facts ? `\n\n---\n${facts}` : "";

  // Claude Code loads a file's path rules and nested CLAUDE.md on Read, not
  // for an MCP read, so they come along here (v0.43, instructions.ts).
  const rules = await rulesFooter(ctx.paths.projectRoot, fileNode.path, ctx.home);
  const rulesBlock = rules ? `\n\n---\n${rules}` : "";

  if (!symbolName) {
    return textContent(`# ${fileNode.path}\n\n${fileNode.content}${factsBlock}${rulesBlock}`);
  }

  const cleanSym = symbolName.trim();
  const symbol = graph.nodes.find(
    (n): n is SymbolNode => n.kind === "symbol" && n.file === fileNode.path && n.name === cleanSym,
  );
  if (!symbol) {
    return errorContent(`graph_read: symbol '${cleanSym}' not found in ${fileNode.path}`);
  }

  const lines = fileNode.content.split(/\r?\n/);
  const body = lines.slice(symbol.start_line - 1, symbol.end_line).join("\n");

  // Point-of-use edit recipe. Claude Code's Edit tool only accepts a file
  // opened with its own Read tool — this slice doesn't satisfy that gate — so
  // without this nudge agents re-Read the whole file before editing (the
  // dogfood log's biggest token leak: the same large file Read 15-19× a
  // session). Hand them the exact targeted Read that satisfies the gate cheaply,
  // with 2 lines of headroom each side for off-by-one safety + unique Edit context.
  const offset = Math.max(1, symbol.start_line - 2);
  const limit = symbol.end_line - symbol.start_line + 1 + 4;
  const editHint =
    `\n\n---\n✎ To edit this symbol: Read("${fileNode.path}", offset=${offset}, limit=${limit}) ` +
    `then Edit — that satisfies Claude Code's read-gate at ~${limit} lines; do NOT re-read the whole file.`;

  const deps = buildDepsFooter(symbol, graph);
  const depsBlock = deps ? `\n\n---\n${deps}` : "";

  const tests = buildTestsFooter(symbol, graph);
  const testsBlock = tests ? `\n\n---\n${tests}` : "";

  return textContent(
    `# ${fileNode.path}::${symbol.name}  (L${symbol.start_line}-${symbol.end_line})\n\n${body}${depsBlock}${testsBlock}${factsBlock}${rulesBlock}${editHint}`,
  );
}

/**
 * Files the AI has told us it edited, each stamped with when.
 *
 * This is process-global and the server outlives any one Claude session, so a
 * plain Set was wrong twice over: it grew without bound, and every later
 * session inherited every earlier session's edits — which then rode into that
 * session's `filesTouched` snapshot as if they'd just been worked on.
 *
 * Bounded by age rather than cleared at Stop because an MCP tool call carries
 * no session id, so there is nothing to key a per-session bucket on; and two
 * Claude windows can share one server, where clearing on the first Stop would
 * wipe the other session mid-flight. The window matches the one
 * `ctx.activity.recentFilePaths` already uses for the human half of the same
 * question, so both halves of "touched this session" finally agree.
 */
const editedFiles = new Map<string, number>();
const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
const EDIT_MAX_ENTRIES = 500;

/** Drop anything past the window, then trim oldest-first if still oversized. */
function pruneEdits(nowMs: number): void {
  for (const [path, ts] of editedFiles) {
    if (nowMs - ts > EDIT_WINDOW_MS) editedFiles.delete(path);
  }
  if (editedFiles.size <= EDIT_MAX_ENTRIES) return;
  // Map preserves insertion order, but re-registering a file refreshes its
  // timestamp without moving it — so sort rather than trusting that order.
  const byAge = [...editedFiles.entries()].sort((a, b) => a[1] - b[1]);
  for (const [path] of byAge.slice(0, editedFiles.size - EDIT_MAX_ENTRIES)) {
    editedFiles.delete(path);
  }
}

async function graphRegisterEdit(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const files = Array.isArray(args?.files)
    ? (args.files as unknown[]).filter((f) => typeof f === "string")
    : [];
  const now = Date.now();
  for (const f of files) {
    // An edit is the strongest relevance signal — record it (weight 2). Resolve
    // to the canonical graph path so it keys to the same node the ranker scores;
    // a new/renamed file simply logs its own path and decays out if unmatched.
    // The tracked edits use the same path, so a "C:\..." one still boosts
    // ranking and reads as "src/a.ts" in the next primer (v0.49).
    const resolved = resolveFileTarget(ctx.graph, f as string);
    const path = "node" in resolved ? resolved.node.path : graphPathOf(ctx.graph.root, f as string);
    editedFiles.set(path, now);
    await logAccess(ctx, { ts: nowIso(), path, source: "register_edit" });
  }
  pruneEdits(now);
  return textContent(
    `Registered ${files.length} edited file(s). Total tracked recently: ${editedFiles.size}.`,
  );
}

/** Recently-registered edits, newest first. Prunes as it reads, so a long-lived
 *  server that stops receiving edits still lets the old ones age out. */
export function getRegisteredEdits(nowMs: number = Date.now()): string[] {
  pruneEdits(nowMs);
  return [...editedFiles.entries()].sort((a, b) => b[1] - a[1]).map(([path]) => path);
}

/** Test seam — the set is process-global and would otherwise leak between tests. */
export function __resetRegisteredEdits(): void {
  editedFiles.clear();
}

const VALID_KINDS = new Set<EntryKind>(["decision", "task", "next", "fact", "blocker"]);

async function contextRemember(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const text = typeof args?.text === "string" ? args.text.trim() : "";
  const kindRaw = typeof args?.kind === "string" ? args.kind : "";
  if (!text) return errorContent("context_remember: 'text' (string) is required");
  if (!VALID_KINDS.has(kindRaw as EntryKind)) {
    return errorContent(
      `context_remember: 'kind' must be one of ${Array.from(VALID_KINDS).join(", ")}`,
    );
  }
  const tags = Array.isArray(args?.tags)
    ? (args.tags as unknown[]).filter((t): t is string => typeof t === "string")
    : [];
  const files = Array.isArray(args?.files)
    ? (args.files as unknown[]).filter((f): f is string => typeof f === "string")
    : [];

  // Staleness anchors: snapshot each linked file's content hash from the live
  // graph, so recall can flag this entry when the code moves on. Files the
  // graph doesn't know simply get no anchor (never flagged).
  const anchors: EntryAnchor[] = [];
  for (const f of files) {
    const resolved = resolveFileTarget(ctx.graph, f);
    if ("node" in resolved) {
      anchors.push({ path: resolved.node.path, hash: resolved.node.file_hash });
    }
  }

  const result = await rememberEntry(ctx.paths, {
    text,
    kind: kindRaw as EntryKind,
    tags,
    files,
    anchors,
  });

  const anchorNote = anchors.length
    ? `\nAnchored to ${anchors.length} file(s) — recall will flag this entry if they change.`
    : "";
  return textContent(
    `Remembered ${result.entry.type} on branch '${result.branch}'.\n` +
      `Stored: ${result.storePath}\n` +
      `CONTEXT.md refreshed: ${result.contextMdPath}${anchorNote}`,
  );
}

const DEFAULT_RECENT_WINDOW_MS = 60 * 60 * 1000;

function recentActivity(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const sinceMs =
    typeof args?.since_ms === "number" && Number.isFinite(args.since_ms)
      ? args.since_ms
      : Date.now() - DEFAULT_RECENT_WINDOW_MS;
  const limit =
    typeof args?.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : undefined;

  let events = ctx.activity.getEvents(sinceMs);
  if (limit) events = events.slice(-limit);

  if (events.length === 0) {
    return textContent(`No human-activity events since ${new Date(sinceMs).toISOString()}.`);
  }

  const lines = [`# Recent human activity (${events.length} events)`, ""];
  for (const e of events) {
    if ("path" in e) {
      lines.push(`- **${e.kind}** ${e.path}  _(${e.ts})_`);
    } else {
      const summary = JSON.stringify(e.details);
      lines.push(`- **${e.kind}** ${summary}  _(${e.ts})_`);
    }
  }
  return textContent(lines.join("\n"));
}

const SCOPE_WORD: Record<SkillScope, string> = { project: "this project", global: "all projects" };

/** Who owns a skill, in the words `list` and `view` use. */
function ownerWord(o: Ownership): string {
  if (o.owner === "synthra") return "written by Synthra";
  if (o.owner === "third_party") return `installed from ${o.source}, read-only`;
  return "the user's own";
}

function outcomeText(o: Outcome, verb: string): ReturnType<typeof textContent> {
  if (o.status === "error") return errorContent(`skill_manage: ${o.error}`);
  if (o.status === "applied") {
    return textContent(
      `${verb}: ${o.path}\nIt is live now: Claude Code picks it up without a restart. (If it doesn't show, the user can run /reload-skills.)`,
    );
  }
  if (o.status === "dropped") {
    return textContent(
      `That change cancels the one that waited for "${o.name}", so nothing waits for it now.`,
    );
  }
  const p = o.proposal;
  const what = p.file ? `${p.file} in ${p.name}` : p.name;
  return textContent(
    `${verb}: waiting for the user's OK in Synthra's Learning tab (proposal ${p.id}, ${what}, ${SCOPE_WORD[p.scope]}). It is not active until approved. Tell the user it is there.${o.always ? " (Changes to the user's own skills and to scripts always wait for the user's OK.)" : ""}`,
  );
}

/** Stuck updates of installed skills: the facts and the steps for Claude, and
 *  "keep" for a skill its repo removed (v0.50, src/learn/skill-fix.ts).
 *  "missing": what a restored backup lists and this machine lacks (v0.53,
 *  src/learn/restore-missing.ts). */
async function skillUpdates(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const action = typeof args?.action === "string" ? args.action : "";
  if (action === "keep") {
    const name = typeof args?.name === "string" ? args.name.trim() : "";
    if (!name) return errorContent("skill_updates: keep needs `name`.");
    const why = await keepSkill(ctx.paths, name);
    if (why) return errorContent(`skill_updates: ${why}`);
    return textContent(
      `Kept: "${name}" stays as it is. Synthra offers it no update and no longer marks it. ("Allow updates" in the Capabilities tab undoes this.)`,
    );
  }
  if (action === "missing") return textContent(missingRequestText(await missingNow(ctx.paths)));
  if (action !== "list") {
    return errorContent("skill_updates: `action` must be 'list', 'keep' or 'missing'.");
  }
  // A model may send "a, b" where the schema says a list: take both.
  const raw = args?.names;
  const given = Array.isArray(raw)
    ? raw.filter((n): n is string => typeof n === "string")
    : typeof raw === "string"
      ? raw.split(/[\s,]+/)
      : [];
  const names = [...new Set(given.map((n) => n.trim()).filter(Boolean))].slice(0, 50);
  const found = await stuckSkills(ctx.paths, names.length ? names : undefined);
  return textContent(fixRequestText(found));
}

async function skillManage(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const str = (k: string) => (typeof args?.[k] === "string" ? (args[k] as string) : undefined);
  const action = str("action");
  const scopeArg = str("scope");
  if (scopeArg !== undefined && scopeArg !== "project" && scopeArg !== "global") {
    return errorContent("skill_manage: `scope` must be 'project' or 'global'.");
  }
  const scope = scopeArg as SkillScope | undefined;
  const name = str("name") ?? "";
  const filePath = str("file_path")?.trim() || undefined;
  const reason = str("reason")?.trim() || undefined;
  const at = scope ? { scope } : {};

  if (action === "list") {
    const [skills, pending] = await Promise.all([
      listSkills(ctx.paths),
      listPending(ctx.paths.skillState),
    ]);
    const owners = await Promise.all(skills.map((s) => ownership(ctx.paths, s)));
    const lines = [
      `# Skills: ${skills.length}`,
      ...(skills.length
        ? skills.map(
            (s, i) =>
              `- \`${s.name}\` (${SCOPE_WORD[s.scope]}, ${ownerWord(owners[i] ?? { owner: "user" })}): ${s.description || "(no description)"}`,
          )
        : ["(none yet)"]),
    ];
    if (pending.length) {
      lines.push(
        "",
        `# Waiting for the user's OK: ${pending.length}`,
        ...pending.map(
          (p) =>
            `- ${p.action} \`${p.name}\`${p.file ? ` ${p.file}` : ""} (${SCOPE_WORD[p.scope]})${p.reason ? `: ${p.reason}` : ""}`,
        ),
      );
    }
    return textContent(lines.join("\n"));
  }

  if (action === "view") {
    if (filePath) {
      const f = await viewSupportFile(ctx.paths, name, scope, filePath);
      if ("error" in f) return errorContent(`skill_manage: ${f.error}`);
      const head = f.waiting
        ? "A change to this file waits for the user's OK; the text below includes it."
        : "";
      return textContent(`${f.path}\n${head}${head ? "\n" : ""}\n${f.text}`);
    }
    const s = await findSkill(ctx.paths, name, scope);
    if (!s)
      return errorContent(`skill_manage: No skill named "${name}"${scope ? ` in ${scope}` : ""}.`);
    markViewed(s.path);
    const [own, w, pending, support] = await Promise.all([
      ownership(ctx.paths, s),
      waitingFor(ctx.paths.skillState, s.path),
      listPending(ctx.paths.skillState),
      listSupportFiles(dirname(s.path)),
    ]);
    const mine = pathKey(s.path);
    const others = pending.filter((p) => p.file && pathKey(skillMdOf(p)) === mine).length;
    const rights =
      own.owner === "synthra"
        ? "Written by Synthra: you may patch or edit it, and add or change its support files."
        : own.owner === "user"
          ? "The user's own skill (Synthra didn't write it): you may patch it and add or change its support files; every change waits for the user's OK. A full rewrite isn't allowed."
          : `Installed from ${own.source} with npx skills: read-only.`;
    const files = support.files.length
      ? `Support files (${support.files.length + support.more}): ${support.files.join(", ")}${support.more ? `, and ${support.more} more` : ""}. Read one with view and file_path.`
      : "No support files yet.";
    const head = [
      `${s.path} (${SCOPE_WORD[s.scope]})`,
      rights,
      ...(own.linkedTo
        ? [`Its folder is a link to ${own.linkedTo}: changes are saved there.`]
        : []),
      files,
      ...(w ? ["A change to SKILL.md waits for the user's OK; the text below includes it."] : []),
      ...(others ? [`${others} change(s) to its support files wait for the user's OK.`] : []),
    ].join("\n");
    return textContent(`${head}\n\n${w ? w.after : s.text}`);
  }

  // Any skill saved or proposed accounts for the work so far (the skill nudge).
  const counted = async (o: Promise<Outcome>, verb: string) => {
    const r = await o;
    if (r.status !== "error") noteSkillSaved(ctx);
    return outcomeText(r, verb);
  };

  if (action === "create") {
    if (!scope) {
      return errorContent(
        "skill_manage: create needs a scope: 'project' (only true in this repo) or 'global' (reusable anywhere).",
      );
    }
    if (!reason) {
      return errorContent(
        "skill_manage: create is the last step. Say in `reason` which existing skills you checked and why none of them fits; if one does, patch it or add a support file to it instead.",
      );
    }
    return counted(
      createSkill(ctx.paths, {
        scope,
        name,
        description: str("description") ?? "",
        body: str("body") ?? "",
        reason,
      }),
      "Skill created",
    );
  }

  if (action === "patch") {
    // A missing or misspelled new_string used to count as "", which made a
    // change into a deletion (v0.54).
    const newString = str("new_string");
    if (newString === undefined) {
      const known = TOOLS.find((t) => t.name === "skill_manage")?.inputSchema.properties ?? {};
      const odd = Object.keys(args ?? {}).filter((k) => !Object.hasOwn(known, k));
      return errorContent(
        `skill_manage: patch needs new_string, the text that replaces old_string. To delete old_string, send new_string as an empty string.${odd.length ? ` Unknown argument: ${odd.slice(0, 5).join(", ").slice(0, 200)}.` : ""} Nothing changed.`,
      );
    }
    return counted(
      patchSkill(ctx.paths, {
        ...at,
        name,
        ...(filePath ? { file_path: filePath } : {}),
        old_string: str("old_string") ?? "",
        new_string: newString,
        ...(reason ? { reason } : {}),
      }),
      filePath ? "Support file patched" : "Skill patched",
    );
  }

  if (action === "edit") {
    const description = str("description");
    const body = str("body");
    return counted(
      editSkill(ctx.paths, {
        ...at,
        name,
        ...(description !== undefined ? { description } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(reason ? { reason } : {}),
      }),
      "Skill rewritten",
    );
  }

  if (action === "write_file" || action === "remove_file") {
    if (!filePath) {
      return errorContent(
        `skill_manage: ${action} needs file_path, relative to the skill's folder (e.g. references/forms.md).`,
      );
    }
    if (action === "remove_file") {
      return counted(
        removeSupportFile(ctx.paths, {
          ...at,
          name,
          file_path: filePath,
          ...(reason ? { reason } : {}),
        }),
        "Support file removed",
      );
    }
    const content = str("content");
    if (content === undefined) return errorContent("skill_manage: write_file needs content.");
    return counted(
      writeSupportFile(ctx.paths, {
        ...at,
        name,
        file_path: filePath,
        content,
        ...(reason ? { reason } : {}),
      }),
      "Support file saved",
    );
  }

  if (action === "archive") {
    return counted(
      archiveMerged(ctx.paths, {
        ...at,
        name,
        absorbed_into: str("absorbed_into") ?? "",
        ...(reason ? { reason } : {}),
      }),
      "Skill archived into its umbrella",
    );
  }

  return errorContent(
    "skill_manage: `action` must be list, view, patch, write_file, remove_file, edit, create or archive.",
  );
}

const KNOWLEDGE_TITLE: Record<KnowledgeTarget, string> = {
  project: ".synthra/MEMORY.md",
  user: "~/.synthra/USER.md",
};

function knowledgeListing(f: KnowledgeFile): string {
  const head = `${KNOWLEDGE_TITLE[f.target]} — ${f.entries.length} ${f.entries.length === 1 ? "entry" : "entries"}, ${f.chars.toLocaleString("en-US")}/${f.limit.toLocaleString("en-US")} chars`;
  if (f.entries.length === 0) return `${head}\n(empty)`;
  return [head, ...f.entries.map((e) => `- ${e.split("\n").join("\n  ")}`)].join("\n");
}

async function memoryTool(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const target = args?.target;
  if (target !== "project" && target !== "user") {
    return errorContent("memory: `target` must be 'project' or 'user'.");
  }
  const { path, limit } = knowledgeLocation(ctx.paths, target);

  const raw = Array.isArray(args?.operations)
    ? (args.operations as unknown[])
    : args?.action === undefined
      ? []
      : [args];
  if (
    raw.length === 0 ||
    (raw.length === 1 && (raw[0] as { action?: unknown }).action === "read")
  ) {
    return textContent(knowledgeListing(await readKnowledge(target, path, limit)));
  }
  const ops: KnowledgeOp[] = [];
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const content = typeof o.content === "string" ? o.content : "";
    const oldText = typeof o.old_text === "string" ? o.old_text : "";
    if (o.action === "add") ops.push({ action: "add", content });
    else if (o.action === "replace") ops.push({ action: "replace", old_text: oldText, content });
    else if (o.action === "remove") ops.push({ action: "remove", old_text: oldText });
    else return errorContent("memory: each change needs an action: add, replace or remove.");
  }

  const r = await updateKnowledge(target, path, ops, limit);
  if (!r.ok) {
    return errorContent(`memory: ${r.error}\n\nCurrent file:\n${knowledgeListing(r.file)}`);
  }
  return textContent(`Saved.\n\n${knowledgeListing(r.file)}`);
}

async function contextRecall(args: Record<string, unknown> | undefined, ctx: ServerContext) {
  const kind =
    typeof args?.kind === "string" && VALID_KINDS.has(args.kind as EntryKind)
      ? (args.kind as EntryKind)
      : undefined;
  const branch = typeof args?.branch === "string" ? args.branch : undefined;
  const limit =
    typeof args?.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : undefined;

  const result = await recallEntries(ctx.paths, { kind, branch, limit });

  if (result.entries.length === 0) {
    const filter = kind ? ` of kind '${kind}'` : "";
    return textContent(`No context entries${filter} on branch '${result.branch}'.`);
  }

  const lines = [`# Context entries — branch: ${result.branch}`, ""];
  for (const e of result.entries) {
    const tags = e.tags.length ? ` [${e.tags.join(", ")}]` : "";
    const stale = staleAnchorPaths(e, ctx.graph);
    const staleNote = stale.length
      ? `  ⚠ possibly stale — ${stale.join(", ")} changed since stored`
      : "";
    lines.push(`- **${e.type}**${tags} (${e.date}): ${e.content}${staleNote}`);
    if (e.files.length) lines.push(`  files: ${e.files.join(", ")}`);
  }
  return textContent(lines.join("\n"));
}

// Best-effort per-call log of Synthra MCP tool usage — powers the dashboard's
// graph-tool-usage metric (#2). A positive signal (how often the graph was
// actually used) vs the blocked-Grep proxy, which misses well-behaved pivots.
async function logToolCall(ctx: ServerContext, tool: string): Promise<void> {
  try {
    await mkdir(dirname(ctx.paths.toolLog), { recursive: true });
    await appendFile(
      ctx.paths.toolLog,
      JSON.stringify({ ts: new Date().toISOString(), tool }) + "\n",
      "utf8",
    );
  } catch {
    // Logging is best-effort; never fail a tool call over it.
  }
}

// Best-effort per-file usage capture (learning layer). Routes through the learn
// runtime when present (folds the decayed aggregate in memory + appends the raw
// log); otherwise appends the raw log directly so a runtime-less context (tests,
// CLI) still records signal. Never throws — callers await it but its own errors
// are swallowed, so telemetry can never fail a tool call.
async function logAccess(ctx: ServerContext, ev: AccessEvent): Promise<void> {
  try {
    if (ctx.learn) await ctx.learn.record(ev);
    else await appendAccess(ctx.paths.accessLog, ev);
  } catch {
    // best-effort
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * One JSON-RPC message from Claude Code. Null for a notification, which gets
 * no answer.
 *
 * Synthra speaks the handshake-based ("legacy") MCP revisions. Claude Code
 * 2.1.274+ first tries the stateless 2026-07-28 revision (`server/discover`);
 * the "Method not found" answer below sends it back to `initialize`, where it
 * asks for 2025-11-25.
 */
export async function handleMcpRequest(
  body: unknown,
  ctx: ServerContext,
  via: McpVia = "http",
): Promise<JsonRpcResponse | null> {
  if (!body || typeof body !== "object") {
    return err(null, ERR.invalidRequest, "Request body must be a JSON-RPC 2.0 object.");
  }

  const req = body as JsonRpcRequest;
  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return err(req.id ?? null, ERR.invalidRequest, "Invalid JSON-RPC envelope.");
  }

  // A notification (no id) gets no JSON-RPC answer: the HTTP route sends
  // 202 Accepted with an empty body, as the spec asks.
  if (req.id === undefined) return null;
  const id = req.id ?? null;

  try {
    switch (req.method) {
      case "initialize": {
        const params = (req.params ?? {}) as {
          protocolVersion?: unknown;
          clientInfo?: { name?: unknown; version?: unknown };
        };
        const protocol = negotiateProtocol(params.protocolVersion);
        const at = nowIso();
        const record = connections.get(ctx) ?? {};
        record[via] = {
          client: typeof params.clientInfo?.name === "string" ? params.clientInfo.name : "unknown",
          ...(typeof params.clientInfo?.version === "string"
            ? { clientVersion: params.clientInfo.version }
            : {}),
          protocol,
          at,
          lastSeen: at,
        };
        connections.set(ctx, record);
        return ok(id, {
          protocolVersion: protocol,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
      }

      case "tools/list":
        touch(ctx, via);
        return ok(id, { tools: listedTools() });

      case "tools/call": {
        const params = req.params ?? {};
        const toolName = typeof params.name === "string" ? params.name : "";
        if (!toolName) return err(id, ERR.invalidParams, "'name' is required for tools/call.");
        const args =
          params.arguments && typeof params.arguments === "object"
            ? (params.arguments as Record<string, unknown>)
            : {};
        void logToolCall(ctx, toolName);
        touch(ctx, via);
        const result = await callTool(toolName, args, ctx);
        return ok(id, result);
      }

      case "ping":
        return ok(id, {});

      default:
        return err(id, ERR.methodNotFound, `Method not found: ${req.method}`);
    }
  } catch (e) {
    return err(id, ERR.internal, (e as Error).message);
  }
}

// Exposed for code that wants to enumerate the tool catalogue without going
// through JSON-RPC (e.g. CLI introspection in M3).
export function listTools(): Array<{ name: string; description: string; inputSchema: unknown }> {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}
